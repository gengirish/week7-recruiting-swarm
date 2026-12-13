/**
 * Token metering and quota enforcement (see docs/CONTRACTS.md F1).
 *
 * Admission (upload, retry) reserves tokens on the period with one conditional UPDATE. Each provider response is
 * recorded as a UsageEvent and draws the reservation down. Lock order is always Application, then UsagePeriod.
 * Server-only: it needs Prisma.
 */
import type { UsageOperation } from "@prisma/client";
import { fail } from "@/lib/api";
import type { QuotaDTO, QuotaErrorDetails } from "@/lib/dto";
import { isFixtureMode } from "@/lib/env";
import { logError } from "@/lib/log";
import { PLANS, RESERVE_TOKENS_PER_RESUME, resolveEntitlement } from "@/lib/plans";
import { prisma } from "@/lib/prisma";

const SCOPE = "usage";

export type UsageContext = { recruiterId: string; applicationId?: string };

type Counts = { inputTokens: number; outputTokens: number };

/** Canned token counts recorded in FIXTURE_MODE=1 (no provider is called). */
export const FIXTURE_USAGE: Record<UsageOperation, Counts> = {
  PARSE: { inputTokens: 7500, outputTokens: 2200 },
  SKILL_JUDGE: { inputTokens: 2000, outputTokens: 1500 },
  DRAFT: { inputTokens: 2000, outputTokens: 1000 },
  EMBED: { inputTokens: 500, outputTokens: 0 },
};

/** Anthropic's usage object as far as we rely on it. Everything is optional so a thin test fake still works. */
type AnthropicUsage = {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
};

/** Cache reads and writes are billed input, so they count towards the input side. */
export function anthropicTokens(usage: AnthropicUsage | null | undefined): Counts {
  return {
    inputTokens: (usage?.input_tokens ?? 0) + (usage?.cache_read_input_tokens ?? 0) + (usage?.cache_creation_input_tokens ?? 0),
    outputTokens: usage?.output_tokens ?? 0,
  };
}

// ---------------------------------------------------------------------------------------------
// Quota
// ---------------------------------------------------------------------------------------------

type PeriodInfo = { periodId: string; limit: number; quota: QuotaDTO };

async function loadPeriod(recruiterId: string, now: Date): Promise<PeriodInfo> {
  const subs = await prisma.subscription.findMany({ where: { recruiterId } });
  const ent = resolveEntitlement(subs, now);
  const limit = PLANS[ent.tier].tokensPerPeriod;
  // Insert-if-missing, then read: an upsert can throw P2002 when two first requests race.
  await prisma.usagePeriod.createMany({
    data: [{ recruiterId, periodStart: ent.periodStart, periodEnd: ent.periodEnd }],
    skipDuplicates: true,
  });
  let row = await prisma.usagePeriod.findUniqueOrThrow({
    where: { recruiterId_periodStart: { recruiterId, periodStart: ent.periodStart } },
  });
  if (row.periodEnd.getTime() !== ent.periodEnd.getTime()) {
    row = await prisma.usagePeriod.update({ where: { id: row.id }, data: { periodEnd: ent.periodEnd } });
  }
  const quota: QuotaDTO = {
    tier: ent.tier,
    limit,
    used: row.usedTokens,
    reserved: row.reservedTokens,
    remaining: Math.max(0, limit - row.usedTokens - row.reservedTokens),
    periodStart: row.periodStart.toISOString(),
    periodEnd: row.periodEnd.toISOString(),
  };
  return { periodId: row.id, limit, quota };
}

export async function getQuota(recruiterId: string, now: Date = new Date()): Promise<QuotaDTO & { periodId: string }> {
  const { periodId, quota } = await loadPeriod(recruiterId, now);
  return { ...quota, periodId };
}

/** Holds `tokens` on the current period. One conditional UPDATE, so concurrent callers can never overshoot the limit. */
export async function reserveTokens(
  recruiterId: string,
  tokens: number,
): Promise<{ ok: true; periodId: string } | { ok: false; quota: QuotaDTO }> {
  const { periodId, limit } = await loadPeriod(recruiterId, new Date());
  const count = await prisma.$executeRaw`
    UPDATE "UsagePeriod"
    SET "reservedTokens" = "reservedTokens" + ${tokens}::int, "updatedAt" = now()
    WHERE "id" = ${periodId}
      AND "usedTokens" + "reservedTokens" + ${tokens}::int <= ${limit}::int`;
  if (count === 1) return { ok: true, periodId };
  return { ok: false, quota: (await loadPeriod(recruiterId, new Date())).quota };
}

/** Gives back tokens that were reserved but never assigned to an application. Best-effort: never throws. */
export async function releasePeriodReservation(periodId: string, tokens: number): Promise<void> {
  if (tokens <= 0) return;
  try {
    await prisma.$executeRaw`
      UPDATE "UsagePeriod"
      SET "reservedTokens" = GREATEST(0, "reservedTokens" - ${tokens}::int), "updatedAt" = now()
      WHERE "id" = ${periodId}`;
  } catch (err) {
    logError(SCOPE, "release_period_failed", err, { periodId, tokens });
  }
}

type LockedApp = { reservedTokens: number; usagePeriodId: string | null };

/** Locks the application row. Always taken before the UsagePeriod row. */
async function lockApplication(tx: Pick<typeof prisma, "$queryRaw">, applicationId: string): Promise<LockedApp | null> {
  const rows = await tx.$queryRaw<LockedApp[]>`
    SELECT "reservedTokens", "usagePeriodId" FROM "Application" WHERE "id" = ${applicationId} FOR UPDATE`;
  return rows[0] ?? null;
}

/** Returns what is left of the application's reservation. Idempotent; never throws. */
export async function releaseApplicationReservation(applicationId: string): Promise<void> {
  try {
    await prisma.$transaction(async (tx) => {
      const app = await lockApplication(tx, applicationId);
      if (!app || app.reservedTokens <= 0) return;
      await tx.$executeRaw`UPDATE "Application" SET "reservedTokens" = 0, "updatedAt" = now() WHERE "id" = ${applicationId}`;
      if (app.usagePeriodId) {
        await tx.$executeRaw`
          UPDATE "UsagePeriod"
          SET "reservedTokens" = GREATEST(0, "reservedTokens" - ${app.reservedTokens}::int), "updatedAt" = now()
          WHERE "id" = ${app.usagePeriodId}`;
      }
    });
  } catch (err) {
    logError(SCOPE, "release_application_failed", err, { applicationId });
  }
}

/**
 * Records one provider response. Duplicate requestId is a no-op. Draws the application's reservation down by up to
 * the tokens used, and adds the tokens to usedTokens. Charged to the application's period when it has one.
 * Never throws: metering must not fail a run.
 */
export async function recordUsage(
  ctx: UsageContext,
  u: { operation: UsageOperation; model: string; inputTokens: number; outputTokens: number; requestId: string },
): Promise<void> {
  try {
    const tokens = Math.max(0, Math.round(u.inputTokens) + Math.round(u.outputTokens));
    const fallbackPeriodId = (await loadPeriod(ctx.recruiterId, new Date())).periodId;
    await prisma.$transaction(async (tx) => {
      const app = ctx.applicationId ? await lockApplication(tx, ctx.applicationId) : null;
      const periodId = app?.usagePeriodId ?? fallbackPeriodId;
      const inserted = await tx.usageEvent.createMany({
        data: [
          {
            usagePeriodId: periodId,
            recruiterId: ctx.recruiterId,
            applicationId: ctx.applicationId ?? null,
            operation: u.operation,
            model: u.model,
            inputTokens: Math.max(0, Math.round(u.inputTokens)),
            outputTokens: Math.max(0, Math.round(u.outputTokens)),
            providerRequestId: u.requestId,
          },
        ],
        skipDuplicates: true,
      });
      if (inserted.count === 0) return;
      const draw = app && app.usagePeriodId ? Math.min(app.reservedTokens, tokens) : 0;
      if (ctx.applicationId && draw > 0) {
        await tx.$executeRaw`
          UPDATE "Application" SET "reservedTokens" = "reservedTokens" - ${draw}::int, "updatedAt" = now()
          WHERE "id" = ${ctx.applicationId}`;
      }
      await tx.$executeRaw`
        UPDATE "UsagePeriod"
        SET "usedTokens" = "usedTokens" + ${tokens}::int,
            "reservedTokens" = GREATEST(0, "reservedTokens" - ${draw}::int),
            "updatedAt" = now()
        WHERE "id" = ${periodId}`;
    });
  } catch (err) {
    logError(SCOPE, "record_failed", err, { operation: u.operation, requestId: u.requestId, applicationId: ctx.applicationId });
  }
}

/** Records an Anthropic response. Call it right after the response, before validating it. No-op without a context. */
export async function recordAnthropicUsage(
  ctx: UsageContext | undefined,
  operation: UsageOperation,
  res: { id?: string; model?: string; usage?: AnthropicUsage | null },
): Promise<void> {
  if (!ctx) return;
  await recordUsage(ctx, { operation, model: res.model ?? "unknown", ...anthropicTokens(res.usage), requestId: res.id || crypto.randomUUID() });
}

/** In FIXTURE_MODE=1 nothing is called, so charge the canned counts. Outside fixture mode this does nothing. */
export async function recordFixtureUsage(ctx: UsageContext | undefined, operation: UsageOperation): Promise<void> {
  if (!ctx || !isFixtureMode()) return;
  await recordUsage(ctx, { operation, model: "fixture", ...FIXTURE_USAGE[operation], requestId: crypto.randomUUID() });
}

// ---------------------------------------------------------------------------------------------
// 402 response
// ---------------------------------------------------------------------------------------------

const num = (n: number) => n.toLocaleString("en-IN"); // same grouping as the billing page
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** The shared QUOTA_EXCEEDED response. `needed` is the tokens the request would reserve. */
export function quotaExceeded(
  quota: QuotaDTO,
  needed: number,
  what: "upload" | "retry" = "upload",
  now: Date = new Date(),
): Response {
  const resumesAllowed = Math.floor(quota.remaining / RESERVE_TOKENS_PER_RESUME);
  const plan = quota.tier === "PRO" ? "Pro" : "Free";
  const until = day(quota.periodEnd);
  // In the payment grace window the cycle is already over, and new quota waits for the renewal.
  const ended = new Date(quota.periodEnd) <= now;
  const left = ended ? "left" : `left until ${until}`;
  const later = ended ? "Try again once your renewal payment goes through." : `Try again after ${until}, when your quota resets.`;
  const head = `This ${what} needs about ${num(needed)} tokens and your ${plan} plan has ${num(quota.remaining)} ${left}.`;
  let tail: string;
  if (quota.tier === "FREE") {
    tail = resumesAllowed > 0 && what === "upload" ? "Upload fewer resumes or upgrade to Pro." : `Upgrade to Pro, or try again after ${until}, when your quota resets.`;
  } else {
    tail = resumesAllowed > 0 && what === "upload" ? "Upload fewer resumes." : later;
  }
  const details: QuotaErrorDetails = { quota, needed, resumesAllowed };
  return fail("QUOTA_EXCEEDED", `${head} ${tail}`, { details });
}
