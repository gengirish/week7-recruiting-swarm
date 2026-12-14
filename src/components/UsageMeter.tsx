import type { BillingDTO } from "@/lib/dto";
import { cn } from "@/lib/utils";
import { formatTokens, meterView, operationRows, resetText, resumesLeftText, type MeterLevel } from "./billing-view";

const FILL: Record<MeterLevel, string> = {
  ok: "bg-blue-600",
  warn: "bg-amber-500",
  full: "bg-red-600",
};
const RESERVED_FILL: Record<MeterLevel, string> = {
  ok: "bg-blue-300",
  warn: "bg-amber-300",
  full: "bg-red-300",
};
const LEVEL_TEXT: Record<MeterLevel, string> = {
  ok: "text-slate-700",
  warn: "text-amber-800",
  full: "text-red-700",
};

export function UsageMeter({ billing }: { billing: BillingDTO }) {
  const { quota, usageByOperation } = billing;
  const m = meterView(quota);
  const rows = operationRows(usageByOperation);
  const valueText = `${m.summary}${m.reservedText ? `, ${m.reservedText}` : ""}`;

  return (
    <section data-testid="usage-meter" aria-labelledby="usage-heading" className="rounded-lg border border-slate-200 bg-white p-5">
      <h2 id="usage-heading" className="text-sm font-semibold text-slate-900">
        Usage this period
      </h2>
      <p className="mt-2 text-sm text-slate-800">{m.summary}</p>

      <div
        role="progressbar"
        aria-label="Tokens used this period"
        aria-valuemin={0}
        aria-valuemax={m.limit}
        aria-valuenow={m.valueNow}
        aria-valuetext={valueText}
        className="mt-2 flex h-3 w-full overflow-hidden rounded-full bg-slate-200"
      >
        <div className={cn("h-full", FILL[m.level])} style={{ width: `${m.usedPct}%` }} />
        <div
          className={cn("h-full border-l border-white", RESERVED_FILL[m.level])}
          style={{ width: `${m.reservedPct}%` }}
        />
      </div>

      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
        <li className="inline-flex items-center gap-1">
          <span aria-hidden className={cn("inline-block h-2 w-2 rounded-sm", FILL[m.level])} /> Used
        </li>
        {m.reservedText && (
          <li className="inline-flex items-center gap-1">
            <span aria-hidden className={cn("inline-block h-2 w-2 rounded-sm", RESERVED_FILL[m.level])} />
            {m.reservedText}
          </li>
        )}
      </ul>

      {m.levelText && (
        <p role={m.level === "full" ? "alert" : "status"} className={cn("mt-2 text-sm font-medium", LEVEL_TEXT[m.level])}>
          {m.levelText}
        </p>
      )}

      <p className="mt-2 text-sm text-slate-600">{resetText(quota)}</p>
      <p className="mt-1 text-sm text-slate-600">{resumesLeftText(m.resumesLeft)}</p>

      {rows.length > 0 && (
        <dl className="mt-4 grid grid-cols-1 gap-x-10 gap-y-1 border-t border-slate-100 pt-3 text-sm sm:grid-cols-2">
          {rows.map((r) => (
            <div key={r.op} className="flex justify-between gap-3">
              <dt className="text-slate-600">{r.label}</dt>
              <dd className="font-medium text-slate-900">{formatTokens(r.tokens)}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
