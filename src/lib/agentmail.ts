/**
 * AgentMail adapter: the only file that knows which email provider is in use.
 * To switch providers, reimplement `deliver` and `parseEmailEvent` here and update the env names in env.ts.
 */
import type { EmailEvent } from "@/lib/types";

/** Sends one email from the configured inbox. The same idempotencyKey never sends twice (kept for 24h). Throws on failure. */
export async function deliver(i: {
  to: string;
  subject: string;
  html: string;
  idempotencyKey?: string;
}): Promise<{ messageId: string }> {
  const { AgentMailClient } = await import("agentmail");
  const client = new AgentMailClient({ apiKey: process.env.AGENTMAIL_API_KEY as string });
  const inbox = (process.env.AGENTMAIL_INBOX as string).trim();
  try {
    const res = await client.inboxes.messages.send(
      inbox,
      { to: [i.to], subject: i.subject, html: i.html },
      { timeoutInSeconds: 30, ...(i.idempotencyKey ? { headers: { "Idempotency-Key": i.idempotencyKey } } : {}) },
    );
    return { messageId: res.messageId };
  } catch (err) {
    throw new Error(describeError(err), { cause: err });
  }
}

/** One readable line; the SDK's own message is a multi-line dump of the status and body. */
function describeError(err: unknown): string {
  const e = err as { statusCode?: number; body?: { message?: unknown } } | null;
  const detail = typeof e?.body?.message === "string" ? e.body.message : err instanceof Error ? err.message : String(err);
  return e?.statusCode ? `AgentMail ${e.statusCode}: ${detail}` : `AgentMail: ${detail}`;
}

/** AgentMail event type -> our event, and the payload field that carries the message id. */
const EVENTS: Record<string, { type: EmailEvent["type"]; field: string }> = {
  "message.delivered": { type: "delivered", field: "delivery" },
  "message.opened": { type: "opened", field: "open" },
  "message.bounced": { type: "failed", field: "bounce" },
  "message.rejected": { type: "failed", field: "reject" },
};

/**
 * Verifies a webhook (Svix signature, 5 min replay window) and translates it.
 * Throws when the signature is invalid; returns null for events we do not track.
 */
export async function parseEmailEvent(raw: string, headers: Headers): Promise<EmailEvent | null> {
  const { Webhook } = await import("svix");
  // svix v2 only checks the signature (it returns nothing), so parse the body separately.
  new Webhook((process.env.AGENTMAIL_WEBHOOK_SECRET ?? "").trim()).verify(raw, {
    "svix-id": headers.get("svix-id") ?? "",
    "svix-timestamp": headers.get("svix-timestamp") ?? "",
    "svix-signature": headers.get("svix-signature") ?? "",
  });
  const payload = JSON.parse(raw) as Record<string, unknown> | null;

  const known = EVENTS[String(payload?.event_type)];
  if (!known) return null;
  const messageId = (payload?.[known.field] as { message_id?: unknown } | undefined)?.message_id;
  return typeof messageId === "string" && messageId ? { type: known.type, messageId } : null;
}
