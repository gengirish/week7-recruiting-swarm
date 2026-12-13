/**
 * Billing test data: one account per state the app has to handle. Used by prisma/seed.ts and the E2E specs.
 * Re-running replaces an account's billing rows, so the result is always the same.
 */
import type { Prisma, PrismaClient, SubscriptionStatus, UsageOperation } from "@prisma/client";
import { PLANS, resolveEntitlement } from "../src/lib/plans";

const DAY = 86_400_000;

/** One resume through the pipeline: 16,700 tokens. */
const RUN: { operation: UsageOperation; inputTokens: number; outputTokens: number }[] = [
  { operation: "PARSE", inputTokens: 7_500, outputTokens: 2_200 },
  { operation: "EMBED", inputTokens: 500, outputTokens: 0 },
  { operation: "SKILL_JUDGE", inputTokens: 2_000, outputTokens: 1_500 },
  { operation: "DRAFT", inputTokens: 2_000, outputTokens: 1_000 },
];
export const TOKENS_PER_RUN = RUN.reduce((n, r) => n + r.inputTokens + r.outputTokens, 0);

type Scenario = {
  about: string;
  resumes: number; // processed this period
  subscription?: { status: SubscriptionStatus; startDay: number; endDay: number; paid: boolean }; // days from today
};

export const BILLING_SCENARIOS = {
  "free-new": { about: "Free, nothing used", resumes: 0 },
  "free-near-limit": { about: "Free, room for exactly one more resume", resumes: 4 },
  "free-over-limit": { about: "Free, quota used up: uploads are blocked", resumes: 6 },
  "pro-active": {
    about: "Pro, mid-cycle",
    resumes: 20,
    subscription: { status: "ACTIVE", startDay: -10, endDay: 20, paid: true },
  },
  "pro-pending": {
    about: "Pro, renewal payment failed and is being retried",
    resumes: 30,
    subscription: { status: "PENDING", startDay: -31, endDay: -1, paid: true },
  },
  "pro-cancelled": {
    about: "Cancelled, Pro until the paid cycle ends",
    resumes: 8,
    subscription: { status: "CANCELLED", startDay: -18, endDay: 12, paid: true },
  },
  "pro-halted": {
    about: "Payment retries exhausted: back on Free",
    resumes: 2,
    subscription: { status: "HALTED", startDay: -35, endDay: -5, paid: true },
  },
} as const satisfies Record<string, Scenario>;

export type ScenarioName = keyof typeof BILLING_SCENARIOS;
export const isScenarioName = (s: string): s is ScenarioName => Object.hasOwn(BILLING_SCENARIOS, s);

/** Replaces the recruiter's billing rows with the scenario. Refuses to delete a subscription it did not create. */
export async function applyBillingScenario(
  prisma: PrismaClient,
  recruiterId: string,
  name: ScenarioName,
  now: Date = new Date(),
): Promise<{ tier: string; used: number }> {
  const s: Scenario = BILLING_SCENARIOS[name];
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const key = `seed_${recruiterId}`;

  return prisma.$transaction(async (tx) => {
    const real = await tx.subscription.count({
      where: { recruiterId, NOT: { razorpaySubscriptionId: { startsWith: "sub_seed_" } } },
    });
    if (real > 0) throw new Error(`${recruiterId} has a real Razorpay subscription; not overwriting it`);
    await tx.subscription.deleteMany({ where: { recruiterId } }); // payments cascade
    await tx.application.updateMany({ where: { usagePeriod: { recruiterId } }, data: { reservedTokens: 0 } });
    await tx.usagePeriod.deleteMany({ where: { recruiterId } }); // events cascade

    const subs = [];
    if (s.subscription) {
      const currentStart = new Date(today + s.subscription.startDay * DAY);
      const currentEnd = new Date(today + s.subscription.endDay * DAY);
      const payments: Prisma.PaymentCreateWithoutSubscriptionInput[] = s.subscription.paid
        ? [
            {
              id: `${key}_payment`,
              razorpayPaymentId: `pay_${key}`,
              amountPaise: PLANS.PRO.amountPaise,
              status: "captured",
              paidAt: currentStart,
            },
          ]
        : [];
      subs.push(
        await tx.subscription.create({
          data: {
            id: `${key}_subscription`,
            recruiterId,
            razorpaySubscriptionId: `sub_${key}`,
            razorpayPlanId: "plan_seed_pro",
            status: s.subscription.status,
            currentStart,
            currentEnd,
            lastEventAt: currentStart,
            payments: { create: payments },
          },
        }),
      );
    }

    const { tier, periodStart, periodEnd } = resolveEntitlement(subs, now);
    const used = s.resumes * TOKENS_PER_RUN;
    await tx.usagePeriod.create({
      data: {
        id: `${key}_period`,
        recruiterId,
        periodStart,
        periodEnd,
        usedTokens: used, // always the sum of the events below
        events: {
          create: Array.from({ length: s.resumes }).flatMap((_, i) =>
            RUN.map((r) => ({
              ...r,
              id: `${key}_${i}_${r.operation}`,
              recruiterId,
              model: "seed",
              providerRequestId: `${key}_${i}_${r.operation}`,
            })),
          ),
        },
      },
    });
    return { tier, used };
  });
}

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/** Made-up subscriptions do not belong in a hosted database unless someone asks for them. */
export function billingSeedAllowed(env: Record<string, string | undefined> = process.env): boolean {
  if (env.SEED_BILLING === "1") return true;
  try {
    return LOCAL_HOSTS.includes(new URL(env.DATABASE_URL ?? "").hostname);
  } catch {
    return false;
  }
}
