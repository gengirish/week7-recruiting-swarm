import Link from "next/link";
import { quotaNoticeView } from "./billing-view";

/** Shown when an upload or retry is refused with QUOTA_EXCEEDED. `message` is the server's text. */
export function QuotaNotice({ message, details }: { message: string; details: unknown }) {
  const v = quotaNoticeView(details);
  return (
    <div data-testid="quota-notice" role="alert" className="mt-1 rounded-md border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900">
      <p>{message}</p>
      {v.fitText && <p className="mt-0.5">{v.fitText}</p>}
      <Link
        href={v.action.href}
        className="mt-1 inline-block font-medium text-blue-700 underline hover:text-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
      >
        {v.action.label}
      </Link>
    </div>
  );
}
