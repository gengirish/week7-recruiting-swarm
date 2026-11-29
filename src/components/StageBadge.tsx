import type { Stage } from "@prisma/client";
import { cn } from "@/lib/utils";

const STYLES: Record<Stage, string> = {
  UPLOADED: "bg-slate-100 text-slate-700",
  PARSED: "bg-slate-100 text-slate-700",
  SCORED: "bg-blue-100 text-blue-800",
  DRAFTED: "bg-amber-100 text-amber-900",
  APPROVED: "bg-indigo-100 text-indigo-800",
  INVITED: "bg-indigo-100 text-indigo-800",
  SCHEDULED: "bg-emerald-100 text-emerald-800",
  ATTENDED: "bg-emerald-100 text-emerald-800",
  NO_SHOW: "bg-orange-100 text-orange-900",
  REJECTED: "bg-slate-200 text-slate-700",
  EXPIRED: "bg-slate-200 text-slate-700",
  FAILED: "bg-red-100 text-red-800",
};

export function StageBadge({ stage, className }: { stage: Stage; className?: string }) {
  return (
    <span className={cn("inline-flex rounded-full px-2 py-0.5 text-xs font-medium", STYLES[stage], className)}>
      {stage.replace("_", " ").toLowerCase()}
    </span>
  );
}

/** Fit-score badge coloured by band: >=75 green, >=50 amber, else red. */
export function FitBadge({ score }: { score: number | null }) {
  if (score == null) {
    return <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-xs font-medium text-slate-600">Pending</span>;
  }
  const band =
    score >= 75
      ? "bg-emerald-100 text-emerald-800"
      : score >= 50
        ? "bg-amber-100 text-amber-900"
        : "bg-red-100 text-red-800";
  return (
    <span
      className={cn("rounded-md px-1.5 py-0.5 text-xs font-semibold tabular-nums", band)}
      aria-label={`Fit score ${score.toFixed(0)} out of 100`}
    >
      {score.toFixed(0)}
    </span>
  );
}
