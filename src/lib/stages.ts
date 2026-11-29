import type { Stage } from "@prisma/client";

/** Linear happy-path order. Terminal side-states (REJECTED/EXPIRED/FAILED/NO_SHOW) are not in it. */
export const STAGE_ORDER: Stage[] = [
  "UPLOADED",
  "PARSED",
  "SCORED",
  "DRAFTED",
  "APPROVED",
  "INVITED",
  "SCHEDULED",
  "ATTENDED",
];

export const TERMINAL_STAGES: Stage[] = ["ATTENDED", "NO_SHOW", "REJECTED", "EXPIRED"];

/** Stages where a workflow run is still doing work (dashboard polls while any card is in one). */
export const ACTIVE_STAGES: Stage[] = ["UPLOADED", "PARSED", "SCORED", "APPROVED"];

const rank = (s: Stage) => {
  const i = STAGE_ORDER.indexOf(s);
  // NO_SHOW sits alongside ATTENDED; other side-states rank past everything so steps short-circuit.
  if (s === "NO_SHOW") return STAGE_ORDER.indexOf("ATTENDED");
  return i === -1 ? Number.POSITIVE_INFINITY : i;
};

/**
 * Idempotency guard for workflow steps: true when `current` is already at or past `target`,
 * meaning the step's work is done (or the application left the happy path) and it must short-circuit.
 */
export function isAtOrPast(current: Stage, target: Stage): boolean {
  return rank(current) >= rank(target);
}

export function isTerminal(stage: Stage): boolean {
  return TERMINAL_STAGES.includes(stage);
}

/** Kanban columns, in display order. */
export const KANBAN_COLUMNS: { key: string; title: string; stages: Stage[] }[] = [
  { key: "new", title: "New / Parsing", stages: ["UPLOADED", "PARSED"] },
  { key: "scored", title: "Scored", stages: ["SCORED"] },
  { key: "approval", title: "Awaiting approval", stages: ["DRAFTED"] },
  { key: "invited", title: "Invited", stages: ["APPROVED", "INVITED"] },
  { key: "scheduled", title: "Scheduled", stages: ["SCHEDULED"] },
  { key: "done", title: "Done / Rejected", stages: ["ATTENDED", "NO_SHOW", "REJECTED", "EXPIRED", "FAILED"] },
];
