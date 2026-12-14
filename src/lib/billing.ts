/**
 * Subscription state. `applySubscription` is the only writer of Subscription status, used by the
 * webhook, verify and cancel, so they all follow the same ordering rules.
 */
import { randomUUID } from "node:crypto";
import type { Prisma, SubscriptionStatus } from "@prisma/client";
import type { BillingDTO } from "@/lib/dto";
import { isRazorpayConfigured, razorpayProPlanId } from "@/lib/env";
import { logEvent } from "@/lib/log";
import { LIVE_STATUSES, resolveEntitlement, TERMINAL_STATUSES } from "@/lib/plans";
import { prisma } from "@/lib/prisma";
import { getQuota } from "@/lib/usage";

/** The fields we read from a Razorpay subscription entity (webhook payload or API response). */
export type RazorpaySubscription = {
  id: string;
  plan_id: string;
  status: string;
  current_start?: number | null;
  current_end?: number | null;
  notes?: unknown; // Razorpay sends [] when there are none
};

export type RazorpayPayment = {
  id: string;
  amount: number;
  currency: string;
  status: string;
  created_at: number;
};

const STATUS_MAP: Record<string, SubscriptionStatus> = {
  created: "CREATED",
  authenticated: "AUTHENTICATED",
  active: "ACTIVE",
  resumed: "ACTIVE", // entity.status can say "resumed" right after a resume
  pending: "PENDING",
  halted: "HALTED",
  paused: "PAUSED",
  cancelled: "CANCELLED",
  completed: "COMPLETED",
  expired: "EXPIRED",
};

/** Same-second events can arrive in any order, so a tie goes to the status further along. */
const RANK: Record<SubscriptionStatus, number> = {
  CREATED: 0,
  AUTHENTICATED: 1,
  ACTIVE: 2,
  PENDING: 3,
  HALTED: 4,
  PAUSED: 5,
  CANCELLED: 6,
  COMPLETED: 6,
  EXPIRED: 6,
};

const isTerminal = (s: SubscriptionStatus) => TERMINAL_STATUSES.includes(s);

const fromUnix = (sec: number | null | undefined): Date | null =>
  typeof sec === "number" && Number.isFinite(sec) ? new Date(sec * 1000) : null;

function recruiterIdFromNotes(notes: unknown): string | null {
  if (!notes || typeof notes !== "object" || Array.isArray(notes)) return null;
  const id = (notes as Record<string, unknown>).recruiterId;
  return typeof id === "string" && id.trim() ? id.trim() : null;
}

type LockedRow = {
  id: string;
  status: SubscriptionStatus;
  currentStart: Date | null;
  currentEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  lastEventAt: Date | null;
};

/** Row lock: a concurrent applySubscription for the same subscription waits here until we commit. */
async function lockRow(tx: Prisma.TransactionClient, razorpaySubscriptionId: string): Promise<LockedRow | null> {
  const rows = await tx.$queryRaw<LockedRow[]>`
    SELECT "id", "status", "currentStart", "currentEnd", "cancelAtPeriodEnd", "lastEventAt"
    FROM "Subscription" WHERE "razorpaySubscriptionId" = ${razorpaySubscriptionId} FOR UPDATE`;
  return rows[0] ?? null;
}

/**
 * Timestamp for state we fetched from Razorpay ourselves (verify, cancel, checkout sync). Our clock has
 * milliseconds and may run ahead of Razorpay's, while webhook created_at is whole seconds on theirs.
 * Losing a tie to an event is safe: events carry the truth and keep coming. Beating an event is not,
 * because the newer truth would be dropped as "older" and nothing would correct it. So go back in time.
 */
export function fetchedStateTime(now: Date = new Date()): Date {
  return new Date(Math.floor(now.getTime() / 1000) * 1000 - 5_000);
}

export async function applySubscription(
  tx: Prisma.TransactionClient,
  entity: RazorpaySubscription,
  reportedAt: Date,
): Promise<{ applied: boolean; subscriptionId: string | null }> {
  const planId = razorpayProPlanId();
  // The Razorpay account may be shared with other products.
  if (!planId || entity.plan_id !== planId) return { applied: false, subscriptionId: null };

  const status = STATUS_MAP[entity.status];
  if (!status) {
    logEvent("billing", "unknown_status", { status: entity.status, razorpaySubscriptionId: entity.id });
    return { applied: false, subscriptionId: null };
  }
  const currentStart = fromUnix(entity.current_start);
  const currentEnd = fromUnix(entity.current_end);

  let row = await lockRow(tx, entity.id);
  if (!row) {
    const recruiterId = recruiterIdFromNotes(entity.notes);
    if (!recruiterId) {
      logEvent("billing", "unknown_subscription", { razorpaySubscriptionId: entity.id });
      return { applied: false, subscriptionId: null };
    }
    // ON CONFLICT DO NOTHING: two first deliveries race on the unique index, and the loser must not error.
    const inserted = await tx.subscription.createMany({
      data: [
        {
          recruiterId,
          razorpaySubscriptionId: entity.id,
          razorpayPlanId: planId,
          status,
          currentStart,
          currentEnd,
          lastEventAt: reportedAt,
        },
      ],
      skipDuplicates: true,
    });
    const created = await tx.subscription.findUniqueOrThrow({
      where: { razorpaySubscriptionId: entity.id },
      select: { id: true },
    });
    if (inserted.count === 1) return { applied: true, subscriptionId: created.id };
    // Lost the race: the winner has committed, so lock its row and apply the normal rules.
    row = await lockRow(tx, entity.id);
    if (!row) return { applied: false, subscriptionId: created.id };
  }

  if (isTerminal(row.status)) return { applied: false, subscriptionId: row.id };
  if (row.lastEventAt) {
    const prev = row.lastEventAt.getTime();
    const next = reportedAt.getTime();
    if (next < prev) return { applied: false, subscriptionId: row.id };
    if (next === prev && RANK[status] < RANK[row.status]) return { applied: false, subscriptionId: row.id };
  }

  await tx.subscription.update({
    where: { id: row.id },
    data: {
      status,
      // A null from Razorpay never erases a stored date.
      currentStart: currentStart ?? row.currentStart,
      currentEnd: currentEnd ?? row.currentEnd,
      lastEventAt: reportedAt,
      cancelAtPeriodEnd: isTerminal(status) ? false : row.cancelAtPeriodEnd,
    },
  });
  return { applied: true, subscriptionId: row.id };
}

/**
 * Upsert by payment id in one statement, whatever the event order. A later event may only move a
 * payment forward from created/authorized, so a late "authorized" never undoes "captured".
 */
export async function recordPayment(
  tx: Prisma.TransactionClient,
  subscriptionId: string,
  payment: RazorpayPayment,
): Promise<void> {
  const paidAt = new Date(payment.created_at * 1000);
  await tx.$executeRaw`
    INSERT INTO "Payment" ("id", "subscriptionId", "razorpayPaymentId", "amountPaise", "currency", "status", "paidAt")
    VALUES (${randomUUID()}, ${subscriptionId}, ${payment.id}, ${payment.amount}, ${payment.currency}, ${payment.status}, ${paidAt})
    ON CONFLICT ("razorpayPaymentId") DO UPDATE SET "status" = EXCLUDED."status"
    WHERE "Payment"."status" IN ('created', 'authorized')`;
}

export async function getBilling(recruiterId: string): Promise<BillingDTO> {
  const [{ periodId, ...quota }, subs] = await Promise.all([
    getQuota(recruiterId),
    prisma.subscription.findMany({ where: { recruiterId }, orderBy: { createdAt: "desc" } }),
  ]);

  const entitled = resolveEntitlement(subs).subscription;
  const shown = entitled ?? subs.find((s) => LIVE_STATUSES.includes(s.status)) ?? null;

  const [usage, payments] = await Promise.all([
    prisma.usageEvent.groupBy({
      by: ["operation"],
      where: { usagePeriodId: periodId },
      _sum: { inputTokens: true, outputTokens: true },
    }),
    prisma.payment.findMany({
      where: { subscription: { recruiterId } },
      orderBy: { paidAt: "desc" },
      take: 12,
    }),
  ]);

  const usageByOperation: BillingDTO["usageByOperation"] = {};
  for (const u of usage) usageByOperation[u.operation] = (u._sum.inputTokens ?? 0) + (u._sum.outputTokens ?? 0);

  return {
    quota,
    subscription: shown
      ? {
          status: shown.status,
          currentEnd: shown.currentEnd?.toISOString() ?? null,
          cancelAtPeriodEnd: shown.cancelAtPeriodEnd,
        }
      : null,
    usageByOperation,
    payments: payments.map((p) => ({
      id: p.id,
      amountPaise: p.amountPaise,
      currency: p.currency,
      status: p.status,
      paidAt: p.paidAt.toISOString(),
    })),
    checkoutEnabled: isRazorpayConfigured(),
  };
}
