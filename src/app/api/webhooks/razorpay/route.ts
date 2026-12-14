import { z } from "zod";
import { fail, ok, withErrors } from "@/lib/api";
import { applySubscription, recordPayment } from "@/lib/billing";
import { isRazorpayWebhookConfigured } from "@/lib/env";
import { logEvent } from "@/lib/log";
import { prisma } from "@/lib/prisma";
import { verifyWebhookSignature, WEBHOOK_EVENTS } from "@/lib/razorpay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SIGNATURE_HEADER = "x-razorpay-signature";
const EVENT_ID_HEADER = "x-razorpay-event-id";

const SubscriptionEntity = z.object({
  id: z.string().min(1),
  plan_id: z.string(),
  status: z.string(),
  current_start: z.number().nullish(),
  current_end: z.number().nullish(),
  notes: z.unknown().optional(),
});
const PaymentEntity = z.object({
  id: z.string().min(1),
  amount: z.number().int(),
  currency: z.string().min(1),
  status: z.string().min(1),
  created_at: z.number(),
});
const Envelope = z.object({
  event: z.string(),
  created_at: z.number(),
  payload: z.object({
    subscription: z.object({ entity: z.unknown() }).optional(),
    payment: z.object({ entity: z.unknown() }).optional(),
  }),
});

export const POST = withErrors(async (req: Request) => {
  if (!isRazorpayWebhookConfigured()) return fail("NOT_CONFIGURED", "webhook not configured");

  // The signature covers the raw bytes, so verify before parsing anything.
  const raw = await req.text();
  const signature = req.headers.get(SIGNATURE_HEADER);
  if (!signature || !verifyWebhookSignature(raw, signature)) return fail("INVALID_SIGNATURE", "invalid signature");

  // Not covered by the signature: only the lastEventAt rule and the unique payment id make a replay harmless.
  const eventId = req.headers.get(EVENT_ID_HEADER)?.trim();
  if (!eventId || eventId.length > 200) return fail("VALIDATION_FAILED", "missing event id");

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return fail("VALIDATION_FAILED", "invalid json");
  }
  const envelope = Envelope.safeParse(json);
  if (!envelope.success) return fail("VALIDATION_FAILED", "invalid payload");
  const { event, created_at, payload } = envelope.data;

  const subscription = SubscriptionEntity.safeParse(payload.subscription?.entity);
  if (!(WEBHOOK_EVENTS as readonly string[]).includes(event) || !subscription.success) {
    logEvent("razorpay-webhook", "ignored", { event, eventId });
    return ok({ ignored: true });
  }
  const payment = PaymentEntity.safeParse(payload.payment?.entity);
  const reportedAt = new Date(created_at * 1000);

  // One transaction: the dedupe row, the state change and the payment commit together or not at all,
  // so a failure leaves nothing behind and Razorpay's retry starts clean.
  const result = await prisma.$transaction(async (tx) => {
    // ON CONFLICT on the id only: any other unique violation must still fail the delivery.
    const inserted = await tx.$executeRaw`
      INSERT INTO "WebhookEvent" ("id", "type") VALUES (${eventId}, ${event}) ON CONFLICT ("id") DO NOTHING`;
    if (inserted === 0) return { duplicate: true as const };

    const applied = await applySubscription(tx, subscription.data, reportedAt);
    // A late event is too old to change state, but its payment is still a fact worth keeping.
    let paymentRecorded = false;
    if (applied.subscriptionId && payment.success) {
      await recordPayment(tx, applied.subscriptionId, payment.data);
      paymentRecorded = true;
    }
    return { duplicate: false as const, applied: applied.applied, paymentRecorded };
  });

  logEvent("razorpay-webhook", result.duplicate ? "duplicate" : "processed", { event, eventId, ...result });
  return ok({ received: true });
});
