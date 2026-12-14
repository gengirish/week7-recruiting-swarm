/**
 * Pure decision logic for the billing UI: status lines, meter numbers, banner and notice rules.
 * No React, no DOM, so it can be unit-tested in the node environment.
 */
import type { SubscriptionStatus, UsageOperation } from "@prisma/client";
import type { BillingDTO, QuotaDTO, QuotaErrorDetails } from "@/lib/dto";
import { LIVE_STATUSES, RESERVE_TOKENS_PER_RESUME } from "@/lib/plans";

export type DateFormatter = (iso: string | null) => string;

/** Medium date in the viewer's locale. Only call from client-fetched data to avoid hydration mismatches. */
export const formatDate: DateFormatter = (iso) => {
  if (!iso) return "the end of the period";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "the end of the period";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(d);
};

const TOKEN_FORMAT = new Intl.NumberFormat("en-IN");
/** 123456 -> "1,23,456". */
export function formatTokens(n: number): string {
  return TOKEN_FORMAT.format(Math.max(0, Math.round(n)));
}

export function hasLiveSubscription(b: BillingDTO): boolean {
  return !!b.subscription && LIVE_STATUSES.includes(b.subscription.status);
}

/** Show "Upgrade to Pro" only when no live subscription exists (a live one blocks a second checkout). */
export function canUpgrade(b: BillingDTO): boolean {
  return !hasLiveSubscription(b);
}

/** Cancel is offered for a live subscription that is not already set to end. */
export function canCancel(b: BillingDTO): boolean {
  return hasLiveSubscription(b) && !b.subscription?.cancelAtPeriodEnd;
}

/**
 * What the cancel prompt promises. Only an ACTIVE subscription runs to the end of its cycle;
 * any other live one is cancelled at once, and its paid time may already be over.
 */
export function cancelPrompt(b: BillingDTO, fmt: DateFormatter = formatDate, now: Date = new Date()): string {
  const end = b.subscription?.currentEnd;
  if (b.quota.tier === "PRO" && end && new Date(end) > now) {
    return `Cancel your subscription? Pro stays active until ${fmt(end)}.`;
  }
  if (b.quota.tier === "PRO") return "Cancel your subscription? Razorpay stops retrying the payment and Pro ends now.";
  return "Cancel your subscription? You can start a new one afterwards.";
}

export type StatusTone = "neutral" | "good" | "warn" | "bad";
export type StatusLine = { text: string; tone: StatusTone };

/** The grace period can run out while Razorpay is still retrying. */
const PENDING_TEXT: Record<BillingDTO["quota"]["tier"], string> = {
  PRO: "We could not collect your last payment. Razorpay is retrying it. Pro stays active for now.",
  FREE: "We could not collect your last payment, so you are on Free limits. Pro returns once a retry succeeds.",
};

export function planStatusLine(b: BillingDTO, fmt: DateFormatter = formatDate): StatusLine {
  const sub = b.subscription;
  const status: SubscriptionStatus | undefined = sub?.status;
  const until = fmt(sub?.currentEnd ?? b.quota.periodEnd);

  if (!sub || status === "CREATED") {
    return { text: "You are on the Free plan.", tone: "neutral" };
  }
  if (status === "HALTED") {
    return {
      text: "Payments failed and Pro has ended. Cancel this subscription to start a new one.",
      tone: "bad",
    };
  }
  if (status === "PENDING") {
    return { text: PENDING_TEXT[b.quota.tier], tone: b.quota.tier === "PRO" ? "warn" : "bad" };
  }
  if (status === "PAUSED") {
    return { text: "Your subscription is paused.", tone: "warn" };
  }
  if (status === "AUTHENTICATED") {
    return { text: "Payment authorised. Pro starts when the first charge settles.", tone: "neutral" };
  }
  if (sub.cancelAtPeriodEnd || status === "CANCELLED" || status === "COMPLETED") {
    if (b.quota.tier === "PRO") {
      return { text: `Cancelled. Pro stays active until ${until}.`, tone: "warn" };
    }
    return { text: "Your Pro subscription has ended. You are on the Free plan.", tone: "neutral" };
  }
  if (status === "ACTIVE" && b.quota.tier === "FREE") {
    return { text: "We are waiting for Razorpay to confirm your renewal. You are on Free limits until then.", tone: "warn" };
  }
  if (status === "ACTIVE") {
    return { text: `Renews on ${until}.`, tone: "good" };
  }
  return { text: "Your Pro subscription has ended. You are on the Free plan.", tone: "neutral" };
}

export type MeterLevel = "ok" | "warn" | "full";

export type MeterView = {
  limit: number;
  used: number;
  reserved: number;
  /** Percent of the bar, each 0..100, usedPct + reservedPct <= 100. */
  usedPct: number;
  reservedPct: number;
  totalPct: number;
  level: MeterLevel;
  levelText: string | null;
  valueNow: number;
  summary: string;
  reservedText: string | null;
  resumesLeft: number;
};

export function meterView(q: QuotaDTO): MeterView {
  const limit = Math.max(0, q.limit);
  const used = Math.max(0, q.used);
  const reserved = Math.max(0, q.reserved);
  const pct = (n: number) => (limit > 0 ? Math.min(100, (n / limit) * 100) : n > 0 ? 100 : 0);
  const usedPct = pct(used);
  const reservedPct = Math.min(pct(reserved), 100 - usedPct);
  const totalPct = Math.min(100, usedPct + reservedPct);
  const ratio = limit > 0 ? (used + reserved) / limit : used + reserved > 0 ? 1 : 0;
  const level: MeterLevel = ratio >= 1 ? "full" : ratio >= 0.8 ? "warn" : "ok";
  const remaining = Math.max(0, limit - used - reserved);
  return {
    limit,
    used,
    reserved,
    usedPct,
    reservedPct,
    totalPct,
    level,
    levelText: level === "full" ? "Limit reached" : level === "warn" ? "Almost full" : null,
    valueNow: Math.min(used + reserved, limit),
    summary: `${formatTokens(used)} of ${formatTokens(limit)} tokens used`,
    reservedText: reserved > 0 ? `${formatTokens(reserved)} in progress` : null,
    resumesLeft: Math.floor(remaining / RESERVE_TOKENS_PER_RESUME),
  };
}

/** In the payment grace window the cycle has already ended, and new quota waits for the renewal. */
export function resetText(q: QuotaDTO, fmt: DateFormatter = formatDate, now: Date = new Date()): string {
  return new Date(q.periodEnd) > now ? `Resets on ${fmt(q.periodEnd)}.` : "Resets when your renewal payment goes through.";
}

export function resumesLeftText(n: number): string {
  if (n <= 0) return "Not enough tokens left for another resume.";
  return n === 1 ? "Room for about 1 more resume." : `Room for about ${formatTokens(n)} more resumes.`;
}

export const OPERATION_LABELS: Record<UsageOperation, string> = {
  PARSE: "Reading resumes",
  SKILL_JUDGE: "Checking skills",
  DRAFT: "Writing outreach",
  EMBED: "Matching",
};

const OPERATION_ORDER: UsageOperation[] = ["PARSE", "SKILL_JUDGE", "DRAFT", "EMBED"];

export function operationRows(by: BillingDTO["usageByOperation"]): { op: UsageOperation; label: string; tokens: number }[] {
  return OPERATION_ORDER.map((op) => ({ op, label: OPERATION_LABELS[op], tokens: by[op] ?? 0 })).filter((r) => r.tokens > 0);
}

export type BannerView = { kind: "PENDING" | "HALTED"; text: string };

/** Dashboard-wide banner. Null for everything that is not payment trouble. */
export function bannerFor(b: BillingDTO | undefined): BannerView | null {
  const status = b?.subscription?.status;
  if (b && status === "PENDING") return { kind: "PENDING", text: PENDING_TEXT[b.quota.tier] };
  if (status === "HALTED") {
    return { kind: "HALTED", text: "Payments failed and your Pro plan has ended. Open Billing to fix this." };
  }
  return null;
}

/** Reads QuotaErrorDetails from an ApiError's untyped details. Null when the shape is wrong. */
export function parseQuotaDetails(details: unknown): QuotaErrorDetails | null {
  if (!details || typeof details !== "object") return null;
  const d = details as Partial<QuotaErrorDetails>;
  if (!d.quota || typeof d.quota !== "object") return null;
  const tier = d.quota.tier;
  if (tier !== "FREE" && tier !== "PRO") return null;
  return {
    quota: d.quota,
    needed: typeof d.needed === "number" ? d.needed : 0,
    resumesAllowed: typeof d.resumesAllowed === "number" ? d.resumesAllowed : 0,
  };
}

export type QuotaNoticeView = {
  action: { href: string; label: string };
  fitText: string | null;
};

export function quotaNoticeView(details: unknown): QuotaNoticeView {
  const d = parseQuotaDetails(details);
  const isPro = d?.quota.tier === "PRO";
  const allowed = d?.resumesAllowed ?? 0;
  return {
    action: isPro
      ? { href: "/dashboard/billing", label: "View usage" }
      : { href: "/dashboard/billing", label: "Upgrade to Pro" },
    fitText: allowed > 0 ? `You have room for ${allowed === 1 ? "1 resume" : `${allowed} resumes`} right now.` : null,
  };
}

/** Polling window after a payment that has not turned into Pro yet. */
export const ACTIVATION_POLL_MS = 3000;
export const ACTIVATION_GIVE_UP_MS = 60_000;
/** After that we keep checking, less often, so the page still updates on its own. */
export const ACTIVATION_SLOW_POLL_MS = 15_000;
