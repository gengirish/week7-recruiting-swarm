/**
 * Records what happened while a resume was parsed, so the dashboard can show it as a swimlane.
 * No I/O: the workflow step creates a recorder, extractProfile fills it, and the step stores the result.
 */
import { z } from "zod";

export const TRACE_LANES = ["pipeline", "claude", "validation", "skills"] as const;

export const ParseTraceStepSchema = z.object({
  lane: z.enum(TRACE_LANES),
  title: z.string(),
  summary: z.string().describe("one line, shown on the swimlane card"),
  status: z.enum(["ok", "warn", "error"]),
  /** Which Claude request this belongs to (1-based); null outside the request loop. */
  attempt: z.number().int().nullable(),
  atMs: z.number().describe("when the step finished, ms since parsing started"),
  durationMs: z.number().nullable(),
  /** Long text. For the "Read the resume" step this is Claude's own reasoning summary. */
  text: z.string().nullable(),
  facts: z.array(z.object({ label: z.string(), value: z.string() })),
  items: z.array(z.string()),
});
export type ParseTraceStep = z.infer<typeof ParseTraceStepSchema>;

export const ParseTraceSchema = z.object({
  source: z.enum(["claude", "fixture"]),
  model: z.string().nullable(),
  startedAt: z.string(),
  steps: z.array(ParseTraceStepSchema),
});
export type ParseTrace = z.infer<typeof ParseTraceSchema>;

type StepInput = Pick<ParseTraceStep, "lane" | "title" | "summary"> &
  Partial<Omit<ParseTraceStep, "lane" | "title" | "summary" | "atMs">>;

export type ParseTraceRecorder = {
  setSource: (source: ParseTrace["source"], model: string | null) => void;
  add: (step: StepInput) => void;
  build: () => ParseTrace;
};

export function createParseTrace(): ParseTraceRecorder {
  const started = Date.now();
  let source: ParseTrace["source"] = "claude";
  let model: string | null = null;
  const steps: ParseTraceStep[] = [];
  return {
    setSource(s, m) {
      source = s;
      model = m;
    },
    add(step) {
      steps.push({
        status: "ok",
        attempt: null,
        durationMs: null,
        text: null,
        facts: [],
        items: [],
        ...step,
        atMs: Date.now() - started,
      });
    },
    build: () => ({ source, model, startedAt: new Date(started).toISOString(), steps: [...steps] }),
  };
}
