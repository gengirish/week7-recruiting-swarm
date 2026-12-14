/**
 * Subscription tiers and the rules that decide which one a recruiter is on.
 * Pure and client-safe: no Prisma client, no I/O. Money is always integer paise.
 */
import type { Subscription, SubscriptionStatus } from "@prisma/client";

export type Tier = "FREE" | "PRO";

export type Plan = {
  tier: Tier;
  name: string;
  amountPaise: number; // per month
  tokensPerPeriod: number;
};

/** Free has no Razorpay plan: Razorpay rejects plans under 100 paise. */
export const PLANS: Record<Tier, Plan> = {
  FREE: { tier: "FREE", name: "Free", amountPaise: 0, tokensPerPeriod: 100_000 },
  PRO: { tier: "PRO", name: "Pro", amountPaise: 99_900, tokensPerPeriod: 1_000_000 },
};

/** Held per resume at upload. A typical run uses about 16k tokens (parse, skill check, draft, embedding). */
export const RESERVE_TOKENS_PER_RESUME = 20_000;

/** How long Pro survives past the paid period while Razorpay retries a payment or a renewal event is late. */
export const PAYMENT_GRACE_MS = 3 * 86_400_000;

/** Monthly cycles to authorise. Razorpay's docs disagree on the maximum; 120 (10 years) fits every stated limit. */
export const PRO_TOTAL_COUNT = 120;

/** A subscription in one of these states blocks a second checkout. */
export const LIVE_STATUSES: SubscriptionStatus[] = ["AUTHENTICATED", "ACTIVE", "PENDING", "HALTED", "PAUSED"];

export const TERMINAL_STATUSES: SubscriptionStatus[] = ["CANCELLED", "COMPLETED", "EXPIRED"];

/** 99900 -> "₹999", 99950 -> "₹999.50". */
export function formatPaise(paise: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: paise % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(paise / 100);
}

export type SubscriptionState = Pick<Subscription, "status" | "currentStart" | "currentEnd">;

/** When this subscription stops granting Pro, or null if it grants nothing. */
export function proUntil(s: SubscriptionState): Date | null {
  if (!s.currentStart || !s.currentEnd) return null;
  switch (s.status) {
    case "ACTIVE":
    case "PENDING":
      return new Date(s.currentEnd.getTime() + PAYMENT_GRACE_MS);
    case "CANCELLED":
    case "COMPLETED":
      return s.currentEnd; // already paid for
    default:
      return null;
  }
}

export type Entitlement<S extends SubscriptionState = SubscriptionState> = {
  tier: Tier;
  periodStart: Date;
  periodEnd: Date;
  subscription: S | null; // the one granting Pro
};

/**
 * Pro when any subscription still grants it, otherwise Free on the UTC calendar month.
 * The Pro period is Razorpay's billing cycle, so new quota only arrives once a renewal is paid.
 */
export function resolveEntitlement<S extends SubscriptionState>(subs: S[], now: Date = new Date()): Entitlement<S> {
  let best: { sub: S; until: Date } | null = null;
  for (const sub of subs) {
    const until = proUntil(sub);
    if (!until || until <= now) continue;
    if (!best || sub.currentStart! > best.sub.currentStart!) best = { sub, until };
  }
  if (best) {
    return { tier: "PRO", periodStart: best.sub.currentStart!, periodEnd: best.sub.currentEnd!, subscription: best.sub };
  }
  return {
    tier: "FREE",
    periodStart: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
    periodEnd: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
    subscription: null,
  };
}
