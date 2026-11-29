import type { ScoreBreakdown as SB } from "@/lib/types";

function Bar({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <div className="flex justify-between text-xs text-slate-600">
        <span>{label}</span>
        <span className="tabular-nums">{value.toFixed(0)} / 100</span>
      </div>
      <div className="mt-1 h-1.5 rounded bg-slate-200">
        <div className="h-1.5 rounded bg-blue-600" style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
      </div>
    </div>
  );
}

function Chips({ title, items, tone }: { title: string; items: string[]; tone: string }) {
  return (
    <div>
      <p className="text-xs font-medium text-slate-700">{title}</p>
      <div className="mt-1 flex flex-wrap gap-1">
        {items.length === 0 && <span className="text-xs text-slate-500">None</span>}
        {items.map((s) => (
          <span key={s} className={`rounded px-1.5 py-0.5 text-xs ${tone}`}>
            {s}
          </span>
        ))}
      </div>
    </div>
  );
}

export function ScoreBreakdown({ breakdown }: { breakdown: SB }) {
  return (
    <div className="space-y-3">
      <Bar label="Semantic score" value={breakdown.semanticScore} />
      <Bar label="Skill coverage" value={breakdown.skillCoverage} />
      <p className="text-xs text-slate-600">
        Fit {breakdown.fitScore.toFixed(1)} = 0.7 × semantic score + 0.3 × skill coverage.{" "}
        {breakdown.meetsMinYears ? "Meets" : "Does not meet"} the minimum years of experience.
      </p>
      <Chips title="Matched skills" items={breakdown.matchedSkills} tone="bg-emerald-100 text-emerald-800" />
      <Chips title="Missing skills" items={breakdown.missingSkills} tone="bg-red-100 text-red-800" />
    </div>
  );
}
