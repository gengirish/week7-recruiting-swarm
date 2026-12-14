import { describe, expect, it } from "vitest";
import type { Stage } from "@prisma/client";
import { boardRefreshMs, isAtOrPast, isTerminal } from "@/lib/stages";
import { isDone, shouldRunStep, shouldSendFollowup, shouldSendReminder } from "@/workflows/guards";

describe("isAtOrPast", () => {
  it("is true for the same and later happy-path stages", () => {
    expect(isAtOrPast("PARSED", "PARSED")).toBe(true);
    expect(isAtOrPast("SCORED", "PARSED")).toBe(true);
    expect(isAtOrPast("SCHEDULED", "INVITED")).toBe(true);
  });
  it("is false for earlier stages", () => {
    expect(isAtOrPast("UPLOADED", "PARSED")).toBe(false);
    expect(isAtOrPast("DRAFTED", "APPROVED")).toBe(false);
  });
  it("treats side-states as past everything (steps short-circuit)", () => {
    for (const s of ["REJECTED", "EXPIRED", "FAILED"] as Stage[]) expect(isAtOrPast(s, "ATTENDED")).toBe(true);
  });
  it("ranks NO_SHOW alongside ATTENDED", () => {
    expect(isAtOrPast("NO_SHOW", "SCHEDULED")).toBe(true);
    expect(isAtOrPast("NO_SHOW", "ATTENDED")).toBe(true);
  });
});

describe("boardRefreshMs", () => {
  it("polls fast while a workflow step is running", () => {
    for (const s of ["UPLOADED", "PARSED", "SCORED", "APPROVED"] as Stage[]) {
      expect(boardRefreshMs(["INVITED", s])).toBe(5_000);
    }
  });
  it("polls slowly while a candidate may still book", () => {
    expect(boardRefreshMs(["DRAFTED", "INVITED"])).toBe(15_000);
  });
  it("stops when nothing can move without the recruiter", () => {
    expect(boardRefreshMs([])).toBe(0);
    expect(boardRefreshMs(["DRAFTED", "SCHEDULED", "REJECTED", "FAILED"])).toBe(0);
  });
});

describe("isTerminal", () => {
  it("flags terminal stages only", () => {
    for (const s of ["ATTENDED", "NO_SHOW", "REJECTED", "EXPIRED"] as Stage[]) expect(isTerminal(s)).toBe(true);
    for (const s of ["UPLOADED", "DRAFTED", "INVITED", "SCHEDULED", "FAILED"] as Stage[]) expect(isTerminal(s)).toBe(false);
  });
});

describe("step short-circuit helpers", () => {
  it("shouldRunStep runs only when the target has not been reached", () => {
    expect(shouldRunStep("UPLOADED", "PARSED")).toBe(true);
    expect(shouldRunStep("PARSED", "PARSED")).toBe(false);
    expect(shouldRunStep("SCORED", "PARSED")).toBe(false);
  });
  it("shouldRunStep never re-runs for FAILED / REJECTED", () => {
    expect(shouldRunStep("FAILED", "PARSED")).toBe(false);
    expect(shouldRunStep("REJECTED", "APPROVED")).toBe(false);
  });
  it("isDone covers terminal stages and FAILED", () => {
    expect(isDone("FAILED")).toBe(true);
    expect(isDone("EXPIRED")).toBe(true);
    expect(isDone("DRAFTED")).toBe(false);
  });
  it("reminders only while SCHEDULED", () => {
    expect(shouldSendReminder("SCHEDULED")).toBe(true);
    expect(shouldSendReminder("ATTENDED")).toBe(false);
    expect(shouldSendReminder("NO_SHOW")).toBe(false);
    expect(shouldSendReminder("INVITED")).toBe(false);
  });
  it("follow-up only while INVITED", () => {
    expect(shouldSendFollowup("INVITED")).toBe(true);
    expect(shouldSendFollowup("SCHEDULED")).toBe(false);
  });
});
