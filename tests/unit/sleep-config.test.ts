import { describe, expect, it } from "vitest";
import {
  BOOKING_WAIT_MS,
  getSleepOverrideMs,
  parseDurationMs,
  planReminderWaits,
  resolveSleepMs,
} from "@/lib/sleep-config";

describe("parseDurationMs", () => {
  it("parses units", () => {
    expect(parseDurationMs("500ms")).toBe(500);
    expect(parseDurationMs("30s")).toBe(30_000);
    expect(parseDurationMs("1m")).toBe(60_000);
    expect(parseDurationMs("2h")).toBe(7_200_000);
    expect(parseDurationMs("5d")).toBe(BOOKING_WAIT_MS);
  });
  it("rejects junk", () => {
    for (const bad of ["", "abc", "5", "-1m", "0s", undefined, null]) expect(parseDurationMs(bad as string)).toBeNull();
  });
});

describe("override", () => {
  it("reads WORKFLOW_SLEEP_OVERRIDE", () => {
    expect(getSleepOverrideMs({ WORKFLOW_SLEEP_OVERRIDE: "1m" })).toBe(60_000);
    expect(getSleepOverrideMs({})).toBeNull();
    expect(getSleepOverrideMs({ WORKFLOW_SLEEP_OVERRIDE: "bogus" })).toBeNull();
  });
  it("resolveSleepMs prefers the override", () => {
    expect(resolveSleepMs(BOOKING_WAIT_MS, null)).toBe(BOOKING_WAIT_MS);
    expect(resolveSleepMs(BOOKING_WAIT_MS, 60_000)).toBe(60_000);
  });
});

describe("planReminderWaits", () => {
  const now = "2026-01-01T00:00:00.000Z";
  it("schedules both reminders for a far-off interview", () => {
    const plan = planReminderWaits({ startsAt: "2026-01-05T10:00:00.000Z", now, overrideMs: null });
    expect(plan.map((p) => p.kind)).toEqual(["REMINDER_24H", "REMINDER_1H"]);
    expect(plan[0].wakeAt).toBe("2026-01-04T10:00:00.000Z");
    expect(plan[1].wakeAt).toBe("2026-01-05T09:00:00.000Z");
  });
  it("skips the 24h reminder when it is already past", () => {
    const plan = planReminderWaits({ startsAt: "2026-01-01T05:00:00.000Z", now, overrideMs: null });
    expect(plan.map((p) => p.kind)).toEqual(["REMINDER_1H"]);
  });
  it("skips both when the interview is within the hour", () => {
    expect(planReminderWaits({ startsAt: "2026-01-01T00:30:00.000Z", now, overrideMs: null })).toEqual([]);
  });
  it("uses short relative sleeps under an override", () => {
    const plan = planReminderWaits({ startsAt: "2026-01-01T00:30:00.000Z", now, overrideMs: 60_000 });
    expect(plan).toEqual([
      { kind: "REMINDER_24H", wakeAt: null, sleepMs: 60_000 },
      { kind: "REMINDER_1H", wakeAt: null, sleepMs: 60_000 },
    ]);
  });
});
