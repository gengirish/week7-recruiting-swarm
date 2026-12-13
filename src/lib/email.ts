import { createHash } from "node:crypto";
import type { EmailStatus } from "@prisma/client";
import { deliver } from "@/lib/agentmail";
import { isEmailSetupMissing, isFixtureMode } from "@/lib/env";
import { logError, logEvent } from "@/lib/log";
import { prisma } from "@/lib/prisma";

type SendResult = { status: "SENT" | "LOGGED" | "FAILED"; messageId: string | null; error?: string };

const NOT_SET_UP = "Email is not set up; add AGENTMAIL_API_KEY and AGENTMAIL_INBOX, then retry";

/** Sends one email. Never throws. LOGGED only in fixture mode; FAILED when the provider is not set up. */
export async function sendEmail(i: {
  to: string;
  subject: string;
  html: string;
  idempotencyKey?: string;
}): Promise<SendResult> {
  if (isEmailSetupMissing()) {
    logError("email", "not_configured", new Error(NOT_SET_UP), { subject: i.subject });
    return { status: "FAILED", messageId: null, error: NOT_SET_UP };
  }
  if (isFixtureMode()) {
    logEvent("email", "email_logged", { to: i.to, subject: i.subject });
    return { status: "LOGGED", messageId: null };
  }
  try {
    const { messageId } = await deliver(i);
    logEvent("email", "email_sent", { to: i.to, subject: i.subject, messageId });
    return { status: "SENT", messageId };
  } catch (err) {
    logError("email", "send_failed", err, { to: i.to, subject: i.subject });
    return { status: "FAILED", messageId: null, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Same email and content -> same key, so a retried step cannot send it twice. A rewritten draft gets a new key. */
function idempotencyKeyFor(emailId: string, ...content: string[]): string {
  return `${emailId}-${createHash("sha256").update(JSON.stringify(content)).digest("hex").slice(0, 32)}`;
}

const ALREADY_SENT: EmailStatus[] = ["SENT", "LOGGED", "DELIVERED", "OPENED"];

/** Idempotent: sends the stored OutreachEmail once and records status, message id and sentAt. */
export async function sendOutreachEmail(emailId: string): Promise<{ status: EmailStatus; skipped: boolean; error?: string }> {
  const email = await prisma.outreachEmail.findUnique({
    where: { id: emailId },
    include: { application: { include: { candidate: true } } },
  });
  if (!email) throw new Error(`OutreachEmail ${emailId} not found`);
  if (ALREADY_SENT.includes(email.status)) return { status: email.status, skipped: true };

  const to = email.application.candidate.email;
  if (!to) {
    await prisma.outreachEmail.update({ where: { id: emailId }, data: { status: "FAILED" } });
    logError("email", "no_candidate_email", new Error("candidate has no email"), { emailId });
    return { status: "FAILED", skipped: false, error: "Candidate has no email address" };
  }

  const { subject, bodyHtml: html } = email;
  const res = await sendEmail({ to, subject, html, idempotencyKey: idempotencyKeyFor(emailId, to, subject, html) });
  await prisma.outreachEmail.update({
    where: { id: emailId },
    data: {
      status: res.status,
      providerMessageId: res.messageId,
      sentAt: res.status === "FAILED" ? null : new Date(),
    },
  });
  return { status: res.status, skipped: false, ...(res.error ? { error: res.error } : {}) };
}
