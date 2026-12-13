/**
 * Razorpay client and signature checks. Never throws at import time: the client is built on first use
 * and only when the keys are configured.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import Razorpay from "razorpay";
import { isRazorpayConfigured } from "@/lib/env";
import { logError } from "@/lib/log";
import { PLANS } from "@/lib/plans";

let cached: { key: string; client: Razorpay } | null = null;
let override: Razorpay | null | undefined;

/** Null when Razorpay is not configured (or in fixture mode: there is no canned payment). */
export function getRazorpay(): Razorpay | null {
  if (override !== undefined) return override;
  if (!isRazorpayConfigured()) return null;
  const keyId = (process.env.RAZORPAY_KEY_ID ?? "").trim();
  const keySecret = (process.env.RAZORPAY_KEY_SECRET ?? "").trim();
  const key = `${keyId}:${keySecret}`;
  if (!cached || cached.key !== key) cached = { key, client: new Razorpay({ key_id: keyId, key_secret: keySecret }) };
  return cached.client;
}

/** Test seam. Pass `undefined` to go back to the real client. */
export function __setRazorpayForTests(fake: Razorpay | null | undefined) {
  override = fake;
}

/** Constant-time check of a hex HMAC-SHA256. False, never a throw, for a missing secret or a malformed signature. */
function hmacMatches(data: string, signature: string, secret: string): boolean {
  if (!secret || !signature) return false;
  const expected = createHmac("sha256", secret).update(data).digest("hex");
  const given = Buffer.from(signature.trim().toLowerCase(), "utf8");
  const want = Buffer.from(expected, "utf8");
  if (given.length !== want.length) return false; // timingSafeEqual throws on unequal lengths
  return timingSafeEqual(given, want);
}

/** `rawBody` must be the exact bytes Razorpay sent, not re-serialised JSON. */
export function verifyWebhookSignature(rawBody: string, signature: string): boolean {
  return hmacMatches(rawBody, signature, (process.env.RAZORPAY_WEBHOOK_SECRET ?? "").trim());
}

/** Razorpay Checkout signs `paymentId|subscriptionId` with the key secret. */
export function verifyCheckoutSignature(i: { paymentId: string; subscriptionId: string; signature: string }): boolean {
  return hmacMatches(`${i.paymentId}|${i.subscriptionId}`, i.signature, (process.env.RAZORPAY_KEY_SECRET ?? "").trim());
}

/** The 10 events to tick when creating the webhook in the Razorpay dashboard. */
export const WEBHOOK_EVENTS = [
  "subscription.authenticated",
  "subscription.activated",
  "subscription.charged",
  "subscription.completed",
  "subscription.updated",
  "subscription.pending",
  "subscription.halted",
  "subscription.cancelled",
  "subscription.paused",
  "subscription.resumed",
] as const;

export const WEBHOOK_PATH = "/api/webhooks/razorpay";

export function razorpayMode(keyId: string): "test" | "live" | null {
  if (keyId.startsWith("rzp_test_")) return "test";
  if (keyId.startsWith("rzp_live_")) return "live";
  return null;
}

type PlanLike = {
  id: string;
  period?: string;
  interval?: number;
  notes?: unknown;
  item?: { amount?: number | string; currency?: string };
};

/** The slice of the Razorpay SDK that setup needs, so a fake can stand in. */
export type PlanApi = {
  plans: {
    all(params: { count: number; skip: number }): Promise<{ items: PlanLike[] }>;
    create(params: {
      period: "monthly";
      interval: number;
      item: { name: string; amount: number; currency: string; description?: string };
      notes: Record<string, string>;
    }): Promise<{ id: string }>;
  };
};

const PAGE = 100;
const MAX_PAGES = 50;

/** Reuses an existing monthly Pro plan we created before (matched by notes and amount), else creates one. */
export async function findOrCreateProPlan(client: PlanApi): Promise<{ planId: string; created: boolean }> {
  const amount = PLANS.PRO.amountPaise;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await client.plans.all({ count: PAGE, skip: page * PAGE });
    for (const p of res.items) {
      const notes = p.notes && typeof p.notes === "object" ? (p.notes as Record<string, unknown>) : {};
      if (
        p.period === "monthly" &&
        p.interval === 1 &&
        notes.app === "recruiting-swarm" &&
        notes.tier === "PRO" &&
        Number(p.item?.amount) === amount &&
        p.item?.currency === "INR"
      ) {
        return { planId: p.id, created: false };
      }
    }
    if (res.items.length < PAGE) break;
  }
  const plan = await client.plans.create({
    period: "monthly",
    interval: 1,
    item: { name: "Recruiting Swarm Pro", amount, currency: "INR", description: "Pro tier, billed monthly" },
    notes: { app: "recruiting-swarm", tier: "PRO" },
  });
  return { planId: plan.id, created: true };
}

/** Thrown by callProvider. The message is generic on purpose: provider internals never reach the client. */
export class PaymentProviderError extends Error {
  constructor() {
    super("Payment provider request failed");
    this.name = "PaymentProviderError";
  }
}

const PROVIDER_TIMEOUT_MS = 12_000;

/** Runs one Razorpay call with a deadline; logs the real error and rethrows a generic one. */
export async function callProvider<T>(op: string, fn: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      fn(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), PROVIDER_TIMEOUT_MS);
      }),
    ]);
  } catch (err) {
    // The SDK rejects with a plain object ({ statusCode, error: { description } }), not an Error.
    const detail =
      err instanceof Error
        ? err.message
        : (err as { error?: { description?: string }; statusCode?: unknown } | null)?.error?.description ?? "provider error";
    logError("razorpay", "provider_call_failed", new Error(String(detail)), { op });
    throw new PaymentProviderError();
  } finally {
    if (timer) clearTimeout(timer);
  }
}
