import type { EmailStatus } from "@prisma/client";
import { isSendgridConfigured } from "@/lib/env";
import { logError, logEvent } from "@/lib/log";
import { prisma } from "@/lib/prisma";

type SendResult = { status: "SENT" | "LOGGED" | "FAILED"; messageId: string | null; error?: string };

/** Sends one email. Never throws. LOGGED when SendGrid is unconfigured or in fixture mode. */
export async function sendEmail(i: {
  to: string;
  subject: string;
  html: string;
  customArgs?: Record<string, string>;
}): Promise<SendResult> {
  if (!isSendgridConfigured()) {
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
    logError("sendgrid", "send_failed", err, { to: i.to, subject: i.subject });
    return { status: "FAILED", messageId: null, error: err instanceof Error ? err.message : String(err) };
  }
}

const ALREADY_SENT: EmailStatus[] = ["SENT", "LOGGED", "DELIVERED", "OPENED"];

/** Idempotent: sends the stored OutreachEmail once and records status, message id and sentAt. */
export async function sendOutreachEmail(emailId: string): Promise<{ status: EmailStatus; skipped: boolean }> {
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
    return { status: "FAILED", skipped: false };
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
  return { status: res.status, skipped: false };
}
