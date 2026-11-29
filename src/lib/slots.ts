import type { BusyInterval, Slot, WorkingHours } from "@/lib/types";

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const LEAD_MS = 2 * 60 * MIN;
const MAX_DAYS = 120;

type Parts = { y: number; m: number; d: number; h: number; min: number };

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

/** Wall-clock parts of an instant in `tz`. */
function partsInTz(ms: number, tz: string): Parts {
  const out: Record<string, number> = {};
  for (const p of formatter(tz).formatToParts(new Date(ms))) {
    if (p.type !== "literal") out[p.type] = Number(p.value);
  }
  return { y: out.year, m: out.month, d: out.day, h: out.hour % 24, min: out.minute };
}

/** UTC ms for a wall-clock time in `tz` (iterative offset correction; DST-safe). */
function zonedToUtc(y: number, m: number, d: number, minutesOfDay: number, tz: string): number {
  const wall = Date.UTC(y, m - 1, d, 0, minutesOfDay);
  let guess = wall;
  for (let i = 0; i < 3; i++) {
    const p = partsInTz(guess, tz);
    const shown = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min);
    const diff = wall - shown;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

function overlapsBusy(start: number, end: number, busy: { s: number; e: number }[]): boolean {
  return busy.some((b) => start < b.e && end > b.s);
}

/**
 * Pure slot finder. Offers slots inside working hours (in workingHours.timezone), weekdays only,
 * at least 2h after `now`, not overlapping busy intervals. Spreads across days: the first free
 * slot of each day, then second slots, etc. Result sorted ascending.
 */
export function findOpenSlotsFromBusy(i: {
  busy: BusyInterval[];
  rangeStart: string;
  rangeEnd: string;
  durationMin: number;
  workingHours: WorkingHours;
  count?: number;
  now?: string;
  stepMin?: number;
}): Slot[] {
  const count = i.count ?? 3;
  const step = i.stepMin ?? 30;
  const { timezone: tz, startHour, endHour } = i.workingHours;
  const rangeStart = Date.parse(i.rangeStart);
  const rangeEnd = Date.parse(i.rangeEnd);
  const now = i.now ? Date.parse(i.now) : Date.now();
  if (count <= 0 || step <= 0 || i.durationMin <= 0) return [];
  if (!Number.isFinite(rangeStart) || !Number.isFinite(rangeEnd) || rangeEnd <= rangeStart) return [];

  const earliest = Math.max(rangeStart, now + LEAD_MS);
  const busy = i.busy
    .map((b) => ({ s: Date.parse(b.start), e: Date.parse(b.end) }))
    .filter((b) => Number.isFinite(b.s) && Number.isFinite(b.e));
  const dur = i.durationMin * MIN;

  const first = partsInTz(rangeStart, tz);
  const last = partsInTz(rangeEnd, tz);
  const lastKey = Date.UTC(last.y, last.m - 1, last.d);

  const perDay: Slot[][] = [];
  let cursor = Date.UTC(first.y, first.m - 1, first.d);
  for (let n = 0; n < MAX_DAYS && cursor <= lastKey; n++, cursor += DAY) {
    const dt = new Date(cursor);
    const wd = dt.getUTCDay();
    if (wd === 0 || wd === 6) continue;
    const y = dt.getUTCFullYear();
    const m = dt.getUTCMonth() + 1;
    const d = dt.getUTCDate();
    const dayEnd = zonedToUtc(y, m, d, endHour * 60, tz);
    const daySlots: Slot[] = [];
    for (let mod = startHour * 60; mod < endHour * 60; mod += step) {
      const s = zonedToUtc(y, m, d, mod, tz);
      const e = s + dur;
      if (e > dayEnd) break;
      if (s < earliest || e > rangeEnd) continue;
      if (overlapsBusy(s, e, busy)) continue;
      daySlots.push({ start: new Date(s).toISOString(), end: new Date(e).toISOString() });
    }
    if (daySlots.length) perDay.push(daySlots);
  }

  const picked: Slot[] = [];
  for (let round = 0; picked.length < count; round++) {
    let any = false;
    for (const day of perDay) {
      if (round < day.length) {
        any = true;
        if (picked.length < count) picked.push(day[round]);
      }
    }
    if (!any) break;
  }
  return picked.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}
