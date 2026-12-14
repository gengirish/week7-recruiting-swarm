import type { ScoreBreakdown as SB } from "@/lib/types";
import { OFFLINE_EMBEDDING_MODEL } from "@/lib/voyage";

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
      {breakdown.embeddingModel === OFFLINE_EMBEDDING_MODEL && (
        <p className="rounded border border-amber-200 bg-amber-50 px-2 py-1 text-xs text-amber-900">
          Offline score: it only counts shared words. Do not compare it with scores made with Voyage.
        </p>
      )}
      <Bar label="Semantic score" value={breakdown.semanticScore} />
      <Bar label="Skill coverage" value={breakdown.skillCoverage} />
      <p className="text-xs text-slate-600">
        Fit {breakdown.fitScore.toFixed(1)} = 0.7 × semantic score + 0.3 × skill coverage.{" "}
        {breakdown.meetsMinYears ? "Meets" : "Does not meet"} the minimum years of experience.
      </p>
      <Chips title="Matched skills" items={breakdown.matchedSkills} tone="bg-emerald-100 text-emerald-800" />
      {breakdown.skillEvidence.length > 0 && (
        <div>
          <p className="text-xs font-medium text-slate-700">Matched by Claude from the parsed profile</p>
          <ul className="mt-1 space-y-1 text-xs text-slate-600">
            {breakdown.skillEvidence.map((e) => (
              <li key={e.skill}>
                <span className="font-medium text-slate-800">{e.skill}:</span> “{e.evidence}”
              </li>
            ))}
          </ul>
        </div>
      )}
      <Chips title="Missing skills" items={breakdown.missingSkills} tone="bg-red-100 text-red-800" />
    </div>
  );
}
