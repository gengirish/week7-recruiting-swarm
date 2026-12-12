"use client";
import { useMemo, useState } from "react";
import { AlertTriangle, Check, X } from "lucide-react";
import type { OutreachEmailDTO } from "@/lib/dto";
import type { ApprovalDecision } from "@/lib/types";

/** Small local HTML -> plain text helper (no server libs). */
export function htmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, "\n\n")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<a\s[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, text: string) =>
      text.replace(/<[^>]+>/g, "").trim() === href ? href : `${text.replace(/<[^>]+>/g, "")} (${href})`,
    )
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function EmailPreview({
  email,
  onDecide,
}: {
  email: OutreachEmailDTO;
  onDecide: (decision: ApprovalDecision) => Promise<void>;
}) {
  const originalBody = useMemo(() => htmlToText(email.bodyHtml), [email.bodyHtml]);
  const [subject, setSubject] = useState(email.subject);
  const [body, setBody] = useState(originalBody);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(decision: ApprovalDecision) {
    setBusy(true);
    setError(null);
    try {
      await onDecide(decision);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Action failed");
    } finally {
      setBusy(false);
    }
  }

  const approve = () => {
    const d: ApprovalDecision = { approve: true };
    if (subject !== email.subject) d.editedSubject = subject;
    if (body !== originalBody) d.editedBody = body;
    return run(d);
  };

  return (
    <div className="space-y-3">
      {email.draftedBy === "template" && (
        <p
          data-testid="template-draft-notice"
          className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
        >
          <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-600" aria-hidden="true" />
          <span>Claude did not write this draft. It comes from a basic template, so review and personalise it before sending.</span>
        </p>
      )}
      <iframe
        title="Email preview"
        sandbox=""
        srcDoc={email.bodyHtml}
        className="h-56 w-full rounded-md border border-slate-200 bg-white"
      />
      <div>
        <label htmlFor="email-subject" className="text-xs font-medium text-slate-700">
          Subject
        </label>
        <input
          id="email-subject"
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
        />
      </div>
      <div>
        <label htmlFor="email-body" className="text-xs font-medium text-slate-700">
          Body (plain text)
        </label>
        <textarea
          id="email-body"
          data-testid="email-body"
          rows={8}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
        />
      </div>
      {rejecting && (
        <div>
          <label htmlFor="reject-reason" className="text-xs font-medium text-slate-700">
            Rejection reason (required)
          </label>
          <textarea
            id="reject-reason"
            data-testid="reject-reason"
            rows={2}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-blue-600"
          />
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="button"
          data-testid="approve-button"
          disabled={busy || !subject.trim() || !body.trim()}
          onClick={approve}
          className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50"
        >
          <Check size={14} /> Approve &amp; send
        </button>
        <button
          type="button"
          data-testid="reject-button"
          disabled={busy || (rejecting && !reason.trim())}
          onClick={() => (rejecting ? run({ approve: false, reason: reason.trim() }) : setRejecting(true))}
          className="inline-flex items-center gap-1 rounded-md border border-red-300 bg-white px-3 py-1.5 text-sm font-medium text-red-800 hover:bg-red-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 disabled:opacity-50"
        >
          <X size={14} /> {rejecting ? "Confirm reject" : "Reject"}
        </button>
      </div>
    </div>
  );
}
