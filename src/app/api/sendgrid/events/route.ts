import { EventWebhook } from "@sendgrid/eventwebhook";
import type { EmailStatus } from "@prisma/client";
import { fail, ok, withErrors } from "@/lib/api";
import { isSendgridWebhookConfigured } from "@/lib/env";
import { logError, logEvent } from "@/lib/log";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SIGNATURE_HEADER = "X-Twilio-Email-Event-Webhook-Signature";
const TIMESTAMP_HEADER = "X-Twilio-Email-Event-Webhook-Timestamp";
const MAX_SKEW_MS = 10 * 60_000;

type SgEvent = { event?: string; emailId?: string; sg_message_id?: string };

/** Target status and the current statuses it may replace (never downgrade OPENED > DELIVERED > SENT). */
const TRANSITIONS: Record<string, { to: EmailStatus; from: EmailStatus[] }> = {
  delivered: { to: "DELIVERED", from: ["DRAFT", "QUEUED", "SENT", "LOGGED", "FAILED"] },
  open: { to: "OPENED", from: ["DRAFT", "QUEUED", "SENT", "LOGGED", "FAILED", "DELIVERED"] },
  bounce: { to: "FAILED", from: ["DRAFT", "QUEUED", "SENT", "LOGGED"] },
  dropped: { to: "FAILED", from: ["DRAFT", "QUEUED", "SENT", "LOGGED"] },
};

async function resolveEmailId(ev: SgEvent): Promise<string | null> {
  if (ev.emailId) {
    const row = await prisma.outreachEmail.findUnique({ where: { id: ev.emailId }, select: { id: true } });
    if (row) return row.id;
  }
  const prefix = ev.sg_message_id?.split(".")[0];
  if (prefix) {
    const row = await prisma.outreachEmail.findFirst({ where: { sendgridMessageId: prefix }, select: { id: true } });
    if (row) return row.id;
  }
  return null;
}

export const POST = withErrors(async (req: Request) => {
  if (!isSendgridWebhookConfigured()) return fail("NOT_CONFIGURED", "webhook not configured");

  const raw = await req.text();
  const signature = req.headers.get(SIGNATURE_HEADER);
  const timestamp = req.headers.get(TIMESTAMP_HEADER);
  if (!signature || !timestamp) return fail("INVALID_SIGNATURE", "missing signature");

  const tsMs = Number(timestamp) * 1000;
  if (!Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > MAX_SKEW_MS) return fail("INVALID_SIGNATURE", "stale timestamp");

  let valid = false;
  try {
    const wh = new EventWebhook();
    const key = wh.convertPublicKeyToECDSA((process.env.SENDGRID_WEBHOOK_PUBLIC_KEY ?? "").trim());
    valid = wh.verifySignature(key, raw, signature, timestamp);
  } catch (err) {
    logError("sendgrid-events", "verify_error", err);
    valid = false;
  }
  if (!valid) return fail("INVALID_SIGNATURE", "invalid signature");

  let events: SgEvent[];
  try {
    const parsed: unknown = JSON.parse(raw);
    events = Array.isArray(parsed) ? (parsed as SgEvent[]) : [];
  } catch {
    return fail("VALIDATION_FAILED", "invalid json");
  }

  let updated = 0;
  for (const ev of events) {
    const rule = ev.event ? TRANSITIONS[ev.event] : undefined;
    if (!rule) continue;
    try {
      const id = await resolveEmailId(ev);
      if (!id) {
        logEvent("sendgrid-events", "email_not_found", { event: ev.event, sgMessageId: ev.sg_message_id });
        continue;
      }
      const res = await prisma.outreachEmail.updateMany({
        where: { id, status: { in: rule.from } },
        data: { status: rule.to },
      });
      updated += res.count;
    } catch (err) {
      logError("sendgrid-events", "event_failed", err, { event: ev.event });
    }
  }
  logEvent("sendgrid-events", "processed", { received: events.length, updated });
  return ok({ received: events.length, updated });
});
