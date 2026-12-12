import type { EmailStatus } from "@prisma/client";
import { isEmailSetupMissing, isFixtureMode } from "@/lib/env";
import { logError, logEvent } from "@/lib/log";
import { prisma } from "@/lib/prisma";

type SendResult = { status: "SENT" | "LOGGED" | "FAILED"; messageId: string | null; error?: string };

const NOT_SET_UP = "Email is not set up; add SENDGRID_API_KEY and SENDGRID_FROM, then retry";

/** SendGrid puts the useful part (e.g. an unverified sender) in the response body, not the error message. */
function sendgridError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const body = (err as { response?: { body?: { errors?: { message?: string }[] } } } | null)?.response?.body;
  const details = (Array.isArray(body?.errors) ? body.errors : []).flatMap((e) => e.message ?? []).join("; ");
  return details ? `${message}: ${details}` : message;
}

/** Sends one email. Never throws. LOGGED only in fixture mode; FAILED when SendGrid is not set up. */
export async function sendEmail(i: {
  to: string;
  subject: string;
  html: string;
  customArgs?: Record<string, string>;
}): Promise<SendResult> {
  if (isEmailSetupMissing()) {
    logError("sendgrid", "not_configured", new Error(NOT_SET_UP), { subject: i.subject, customArgs: i.customArgs });
    return { status: "FAILED", messageId: null, error: NOT_SET_UP };
  }
  if (isFixtureMode()) {
    logEvent("sendgrid", "email_logged", { to: i.to, subject: i.subject, customArgs: i.customArgs });
    return { status: "LOGGED", messageId: null };
  }
  try {
    const mod = await import("@sendgrid/mail");
    const sg = mod.default ?? mod;
    sg.setApiKey(process.env.SENDGRID_API_KEY as string);
    const [response] = await sg.send({
      to: i.to,
      from: process.env.SENDGRID_FROM as string,
      subject: i.subject,
      html: i.html,
      customArgs: i.customArgs,
    });
    const header = response?.headers?.["x-message-id"];
    const messageId = typeof header === "string" ? header : null;
    logEvent("sendgrid", "email_sent", { to: i.to, subject: i.subject, messageId });
    return { status: "SENT", messageId };
  } catch (err) {
    const error = sendgridError(err);
    logError("sendgrid", "send_failed", new Error(error), { to: i.to, subject: i.subject });
    return { status: "FAILED", messageId: null, error };
  }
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
    logError("sendgrid", "no_candidate_email", new Error("candidate has no email"), { emailId });
    return { status: "FAILED", skipped: false, error: "Candidate has no email address" };
  }

  const res = await sendEmail({ to, subject: email.subject, html: email.bodyHtml, customArgs: { emailId } });
  await prisma.outreachEmail.update({
    where: { id: emailId },
    data: {
      status: res.status,
      sendgridMessageId: res.messageId,
      sentAt: res.status === "FAILED" ? null : new Date(),
    },
  });
  return { status: res.status, skipped: false, ...(res.error ? { error: res.error } : {}) };
}
