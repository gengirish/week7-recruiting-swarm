import { describe, it, expect } from "vitest";
import { findOpenSlotsFromBusy } from "@/lib/slots";

const IST = { timezone: "Asia/Kolkata", startHour: 10, endHour: 18 };
const NY = { timezone: "America/New_York", startHour: 9, endHour: 17 };

// 2026-11-30 is a Monday.
const base = {
  durationMin: 30,
  now: "2026-11-30T00:00:00Z",
};

describe("findOpenSlotsFromBusy", () => {
  it("offers slots inside working hours in Asia/Kolkata, one per day first, sorted", () => {
    const slots = findOpenSlotsFromBusy({
      ...base,
      busy: [],
      rangeStart: "2026-11-30T00:00:00Z",
      rangeEnd: "2026-12-04T23:59:00Z",
      workingHours: IST,
    });
    expect(slots).toHaveLength(3);
    // 10:00 IST = 04:30Z
    expect(slots.map((s) => s.start)).toEqual([
      "2026-11-30T04:30:00.000Z",
      "2026-12-01T04:30:00.000Z",
      "2026-12-02T04:30:00.000Z",
    ]);
    expect(slots[0].end).toBe("2026-11-30T05:00:00.000Z");
  });

  it("skips weekends", () => {
    const slots = findOpenSlotsFromBusy({
      ...base,
      busy: [],
      rangeStart: "2026-12-05T00:00:00Z",
      rangeEnd: "2026-12-06T23:59:00Z",
      workingHours: IST,
    });
    expect(slots).toEqual([]);
  });

  it("respects the 2h lead time", () => {
    const slots = findOpenSlotsFromBusy({
      durationMin: 30,
      now: "2026-11-30T04:30:00Z", // 10:00 IST
      busy: [],
      rangeStart: "2026-11-30T00:00:00Z",
      rangeEnd: "2026-11-30T23:00:00Z",
      workingHours: IST,
      count: 1,
    });
    expect(slots[0].start).toBe("2026-11-30T06:30:00.000Z"); // 12:00 IST
  });

  it("avoids busy intervals", () => {
    const busy = [{ start: "2026-11-30T04:30:00Z", end: "2026-11-30T06:00:00Z" }]; // 10:00-11:30 IST
    const slots = findOpenSlotsFromBusy({
      ...base,
      busy,
      rangeStart: "2026-11-30T00:00:00Z",
      rangeEnd: "2026-11-30T23:00:00Z",
      workingHours: IST,
      count: 2,
    });
    expect(slots[0].start).toBe("2026-11-30T06:00:00.000Z");
    for (const s of slots) {
      const free = Date.parse(s.start) >= Date.parse(busy[0].end) || Date.parse(s.end) <= Date.parse(busy[0].start);
      expect(free).toBe(true);
    }
  });

  it("a busy block ending mid-slot blocks overlapping slots only", () => {
    const slots = findOpenSlotsFromBusy({
      ...base,
      busy: [{ start: "2026-11-30T04:45:00Z", end: "2026-11-30T05:15:00Z" }],
      rangeStart: "2026-11-30T00:00:00Z",
      rangeEnd: "2026-11-30T23:00:00Z",
      workingHours: IST,
      count: 1,
    });
    // 04:30-05:00 overlaps, 05:00-05:30 overlaps, 05:30 is free
    expect(slots[0].start).toBe("2026-11-30T05:30:00.000Z");
  });

  it("returns [] when every day in range is busy", () => {
    const slots = findOpenSlotsFromBusy({
      ...base,
      busy: [{ start: "2026-11-30T00:00:00Z", end: "2026-12-02T00:00:00Z" }],
      rangeStart: "2026-11-30T00:00:00Z",
      rangeEnd: "2026-12-01T18:00:00Z",
      workingHours: IST,
    });
    expect(slots).toEqual([]);
  });

  it("skips fully busy days but uses later ones", () => {
    const slots = findOpenSlotsFromBusy({
      ...base,
      busy: [{ start: "2026-11-30T00:00:00Z", end: "2026-12-01T00:00:00Z" }],
      rangeStart: "2026-11-30T00:00:00Z",
      rangeEnd: "2026-12-02T23:00:00Z",
      workingHours: IST,
      count: 1,
    });
    expect(slots[0].start.startsWith("2026-12-01")).toBe(true);
  });

  it("respects count and fills in extra slots when fewer days than count", () => {
    const slots = findOpenSlotsFromBusy({
      ...base,
      busy: [],
      rangeStart: "2026-11-30T00:00:00Z",
      rangeEnd: "2026-11-30T23:00:00Z",
      workingHours: IST,
      count: 4,
    });
    expect(slots).toHaveLength(4);
    const starts = slots.map((s) => s.start);
    expect(starts).toEqual([...starts].sort());
    expect(new Set(starts).size).toBe(4);
  });

  it("honors durationMin and does not run past end of day", () => {
    const slots = findOpenSlotsFromBusy({
      ...base,
      durationMin: 60,
      busy: [],
      rangeStart: "2026-11-30T00:00:00Z",
      rangeEnd: "2026-11-30T23:00:00Z",
      workingHours: IST,
      count: 100,
    });
    expect(slots[slots.length - 1].end).toBe("2026-11-30T12:30:00.000Z"); // 18:00 IST
    expect(slots.every((s) => Date.parse(s.end) - Date.parse(s.start) === 3_600_000)).toBe(true);
  });

  it("handles America/New_York standard time (UTC-5)", () => {
    const slots = findOpenSlotsFromBusy({
      ...base,
      busy: [],
      rangeStart: "2026-11-30T00:00:00Z",
      rangeEnd: "2026-11-30T23:00:00Z",
      workingHours: NY,
      count: 1,
    });
    expect(slots[0].start).toBe("2026-11-30T14:00:00.000Z"); // 09:00 EST
  });

  it("is DST-aware across the NY spring-forward week (2027-03-14)", () => {
    const slots = findOpenSlotsFromBusy({
      durationMin: 30,
      now: "2027-03-01T00:00:00Z",
      busy: [],
      rangeStart: "2027-03-12T00:00:00Z",
      rangeEnd: "2027-03-16T23:00:00Z",
      workingHours: NY,
      count: 3,
    });
    expect(slots.map((s) => s.start)).toEqual([
      "2027-03-12T14:00:00.000Z", // Fri 09:00 EST
      "2027-03-15T13:00:00.000Z", // Mon 09:00 EDT
      "2027-03-16T13:00:00.000Z", // Tue 09:00 EDT
    ]);
  });

  it("is DST-aware across the NY fall-back week (2026-11-01)", () => {
    const slots = findOpenSlotsFromBusy({
      durationMin: 30,
      now: "2026-10-25T00:00:00Z",
      busy: [],
      rangeStart: "2026-10-30T00:00:00Z",
      rangeEnd: "2026-11-03T23:00:00Z",
      workingHours: NY,
      count: 3,
    });
    expect(slots.map((s) => s.start)).toEqual([
      "2026-10-30T13:00:00.000Z", // Fri 09:00 EDT
      "2026-11-02T14:00:00.000Z", // Mon 09:00 EST
      "2026-11-03T14:00:00.000Z",
    ]);
  });

  it("returns [] for an empty range", () => {
    expect(
      findOpenSlotsFromBusy({
        ...base,
        busy: [],
        rangeStart: "2026-11-30T10:00:00Z",
        rangeEnd: "2026-11-30T10:00:00Z",
        workingHours: IST,
      }),
    ).toEqual([]);
  });

  it("returns [] when the range sits inside the lead window", () => {
    expect(
      findOpenSlotsFromBusy({
        durationMin: 30,
        now: "2026-11-30T04:00:00Z",
        busy: [],
        rangeStart: "2026-11-30T04:00:00Z",
        rangeEnd: "2026-11-30T05:30:00Z",
        workingHours: IST,
      }),
    ).toEqual([]);
  });
});
