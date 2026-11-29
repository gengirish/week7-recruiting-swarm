import type { Stage } from "@prisma/client";
import { isAtOrPast, isTerminal } from "@/lib/stages";

/** True when a step targeting `target` still has work to do for an application at `current`. */
export function shouldRunStep(current: Stage, target: Stage): boolean {
  return !isAtOrPast(current, target);
}

/** True when the application has left the happy path for good (terminal or FAILED): nothing more to do. */
export function isDone(stage: Stage): boolean {
  return isTerminal(stage) || stage === "FAILED";
}

/** Reminders only go out while the interview is still scheduled (not attended, no-show or failed). */
export function shouldSendReminder(stage: Stage): boolean {
  return stage === "SCHEDULED";
}

/** A follow-up only makes sense while the candidate is invited but has not booked. */
export function shouldSendFollowup(stage: Stage): boolean {
  return stage === "INVITED";
}
