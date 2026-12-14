import type { EmailStatus } from "@prisma/client";
import { parseEmailEvent } from "@/lib/agentmail";
import { fail, ok, withErrors } from "@/lib/api";
import { isEmailWebhookConfigured } from "@/lib/env";
import { logError, logEvent } from "@/lib/log";
import { prisma } from "@/lib/prisma";
import type { EmailEvent } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Target status and the current statuses it may replace (never downgrade OPENED > DELIVERED > SENT). */
const TRANSITIONS: Record<EmailEvent["type"], { to: EmailStatus; from: EmailStatus[] }> = {
  delivered: { to: "DELIVERED", from: ["DRAFT", "QUEUED", "SENT", "LOGGED", "FAILED"] },
  opened: { to: "OPENED", from: ["DRAFT", "QUEUED", "SENT", "LOGGED", "FAILED", "DELIVERED"] },
  failed: { to: "FAILED", from: ["DRAFT", "QUEUED", "SENT", "LOGGED"] },
};

/** Delivery events from the email provider. A database error returns 500, so the provider sends the event again. */
export const POST = withErrors(async (req: Request) => {
  if (!isEmailWebhookConfigured()) return fail("NOT_CONFIGURED", "webhook not configured");

  const raw = await req.text();
  let event: EmailEvent | null;
  try {
    event = await parseEmailEvent(raw, req.headers);
  } catch (err) {
    logError("email-events", "verify_failed", err);
    return fail("INVALID_SIGNATURE", "invalid signature");
  }
  if (!event) return ok({ updated: 0 });

  const rule = TRANSITIONS[event.type];
  const { count } = await prisma.outreachEmail.updateMany({
    where: { providerMessageId: event.messageId, status: { in: rule.from } },
    data: { status: rule.to },
  });
  // 0 is normal: a repeated event, or other mail sent from the same inbox.
  logEvent("email-events", "processed", { ...event, updated: count });
  return ok({ updated: count });
});
