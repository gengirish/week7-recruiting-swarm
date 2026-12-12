"use client";
import { useState } from "react";
import useSWR from "swr";
import { AlertTriangle, CheckCircle2, XCircle } from "lucide-react";
import type { ApplicationDTO, ParseTraceDTO } from "@/lib/dto";
import type { ParseTrace, ParseTraceStep } from "@/lib/parse-trace";
import { cn } from "@/lib/utils";
import { fetcher } from "./fetcher";

const LANES: { key: ParseTraceStep["lane"]; title: string; hint: string }[] = [
  { key: "pipeline", title: "Pipeline", hint: "Loads and saves" },
  { key: "claude", title: "Claude", hint: "Reads and reasons" },
  { key: "validation", title: "Validation", hint: "Checks the schema" },
  { key: "skills", title: "Skill cleanup", hint: "Unifies names" },
];

// Swimlane geometry in px. Cards sit in fixed cells so the connectors can be computed without measuring the DOM.
const LABEL_W = 112;
const COL_W = 168;
const GAP = 28;
const ROW_H = 92;
const CARD_H = 64;

const STATUS = {
  ok: { Icon: CheckCircle2, icon: "text-emerald-600", card: "border-slate-300", label: "Succeeded" },
  warn: { Icon: AlertTriangle, icon: "text-amber-600", card: "border-amber-300 bg-amber-50", label: "Warning" },
  error: { Icon: XCircle, icon: "text-red-600", card: "border-red-300 bg-red-50", label: "Failed" },
} as const;

const seconds = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
const laneIndex = (s: ParseTraceStep) => LANES.findIndex((l) => l.key === s.lane);
const cardX = (i: number) => LABEL_W + i * COL_W + GAP / 2;
const laneY = (s: ParseTraceStep) => laneIndex(s) * ROW_H + ROW_H / 2;

function Connectors({ steps }: { steps: ParseTraceStep[] }) {
  return (
    <svg className="pointer-events-none absolute inset-0 h-full w-full text-slate-400" aria-hidden="true">
      <defs>
        <marker id="swimlane-arrow" viewBox="0 0 6 6" refX="6" refY="3" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M0 0L6 3L0 6z" fill="currentColor" />
        </marker>
      </defs>
      {steps.slice(1).map((next, i) => {
        const from = cardX(i) + COL_W - GAP;
        const to = cardX(i + 1);
        return (
          <path
            key={i}
            d={`M${from} ${laneY(steps[i])}H${(from + to) / 2}V${laneY(next)}H${to}`}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            markerEnd="url(#swimlane-arrow)"
          />
        );
      })}
    </svg>
  );
}

function StepDetail({ step }: { step: ParseTraceStep }) {
  const isReasoning = step.lane === "claude" && step.title === "Read the resume";
  return (
    <section
      id="swimlane-detail"
      data-testid="swimlane-detail"
      aria-live="polite"
      className="mt-4 rounded-lg border border-slate-200 p-4"
    >
      <h3 className="text-sm font-semibold text-slate-900">
        {isReasoning ? "Claude's reasoning" : step.title}
        {step.attempt != null && step.attempt > 1 && ` (try ${step.attempt})`}
      </h3>
      {isReasoning && (
        <p className="mt-0.5 text-xs text-slate-500">
          A summary written by the API. The full chain of thought is never returned.
        </p>
      )}
      {step.text && (
        <p className="mt-2 max-h-80 max-w-prose overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed text-slate-800">
          {step.text}
        </p>
      )}
      {step.items.length > 0 && (
        <ul className="mt-3 list-disc space-y-0.5 pl-5 text-sm text-slate-700">
          {step.items.map((item, i) => (
            <li key={i}>{item}</li>
          ))}
        </ul>
      )}
      {(step.facts.length > 0 || step.durationMs != null) && (
        <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-2 border-t border-slate-100 pt-3 text-xs">
          {step.durationMs != null && (
            <div>
              <dt className="text-slate-500">Request time</dt>
              <dd className="font-medium tabular-nums text-slate-800">{seconds(step.durationMs)}</dd>
            </div>
          )}
          {step.facts.map((f) => (
            <div key={f.label}>
              <dt className="text-slate-500">{f.label}</dt>
              <dd className="font-medium tabular-nums text-slate-800">{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

function Swimlane({ trace }: { trace: ParseTrace }) {
  const { steps } = trace;
  // Open on Claude's first step, because the reasoning is what people come here for.
  const [selected, setSelected] = useState(() => Math.max(0, steps.findIndex((s) => s.lane === "claude")));
  const current = steps[selected];
  if (!current) return <p className="text-sm text-slate-600">No steps were recorded for this resume.</p>;

  return (
    <>
      <div className="overflow-x-auto rounded-lg border border-slate-200" data-testid="swimlane">
        <div className="relative min-w-full" style={{ width: LABEL_W + steps.length * COL_W, height: LANES.length * ROW_H }}>
          {LANES.map((lane, i) => (
            <div
              key={lane.key}
              className={cn("border-slate-200", i % 2 === 0 ? "bg-slate-50" : "bg-white", i > 0 && "border-t")}
              style={{ height: ROW_H }}
            >
              <div
                className="sticky left-0 z-10 flex h-full flex-col justify-center border-r border-slate-200 bg-inherit px-3"
                style={{ width: LABEL_W }}
              >
                <span className="text-xs font-semibold text-slate-800">{lane.title}</span>
                <span className="text-xs text-slate-500">{lane.hint}</span>
              </div>
            </div>
          ))}
          <Connectors steps={steps} />
          <ol aria-label="Parsing steps in order">
            {steps.map((s, i) => {
              const { Icon, icon, card, label } = STATUS[s.status];
              return (
                <li
                  key={i}
                  className="absolute"
                  style={{ left: cardX(i), top: laneY(s) - CARD_H / 2, width: COL_W - GAP, height: CARD_H }}
                >
                  <button
                    type="button"
                    data-testid="swimlane-step"
                    data-lane={s.lane}
                    aria-pressed={i === selected}
                    aria-controls="swimlane-detail"
                    onClick={() => setSelected(i)}
                    className={cn(
                      "flex h-full w-full flex-col justify-center rounded-md border bg-white px-2 text-left hover:border-blue-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600",
                      card,
                      i === selected && "border-blue-600 ring-1 ring-blue-600",
                    )}
                  >
                    <span className="flex items-start gap-1 text-xs font-medium leading-tight text-slate-900">
                      <Icon size={13} className={cn("mt-px shrink-0", icon)} aria-label={label} />
                      {s.title}
                    </span>
                    <span className="mt-0.5 w-full truncate text-xs text-slate-600">{s.summary}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      </div>
      <StepDetail step={current} />
    </>
  );
}

export function ParseSwimlane({ app }: { app: ApplicationDTO }) {
  // updatedAt is in the key so the trace reloads when the board sees the application move on.
  const { data, error, isLoading } = useSWR<ParseTraceDTO>(
    [`/api/applications/${app.id}/trace`, app.updatedAt],
    ([url]: [string, string]) => fetcher<ParseTraceDTO>(url),
    { keepPreviousData: true },
  );
  const parsing = app.stage === "UPLOADED";

  if (error) {
    return (
      <p role="alert" className="rounded-md bg-red-50 p-2 text-sm text-red-800">
        {error instanceof Error ? error.message : "Could not load the parser steps"}
      </p>
    );
  }
  if (isLoading || !data) return <p className="text-sm text-slate-500">Loading…</p>;
  if (!data.trace) {
    return (
      <p className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-600">
        {parsing
          ? "Claude is still reading this resume. The steps appear here when it finishes."
          : "No reasoning was recorded for this resume because it was parsed before this view existed. Upload it again to see the steps."}
      </p>
    );
  }
  return (
    <>
      <p className="mb-3 text-sm text-slate-600">
        {parsing
          ? "Parsing is still running. These are the steps from the last try."
          : "How this resume became a profile, from left to right. Select a step for details."}
      </p>
      <Swimlane key={data.trace.startedAt} trace={data.trace} />
    </>
  );
}
