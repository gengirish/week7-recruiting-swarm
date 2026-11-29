/**
 * Durable-sleep durations for the candidate pipeline, with the WORKFLOW_SLEEP_OVERRIDE test hook.
 * Pure: no I/O. The env var is read inside a step (the workflow sandbox has no process.env).
 */
import type { EmailKind } from "@prisma/client";

const UNIT_MS: Record<string, number> = {
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
};

/** Parses "500ms" | "30s" | "1m" | "2h" | "5d" into milliseconds. Returns null when invalid or <= 0. */
export function parseDurationMs(input: string | undefined | null): number | null {
  if (!input) return null;
  const m = /^\s*(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w)\s*$/i.exec(input);
  if (!m) return null;
  const ms = Math.round(Number(m[1]) * UNIT_MS[m[2].toLowerCase()]);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

export const BOOKING_WAIT_MS = 5 * UNIT_MS.d;
export const REMINDER_24H_MS = 24 * UNIT_MS.h;
export const REMINDER_1H_MS = UNIT_MS.h;

/** WORKFLOW_SLEEP_OVERRIDE (e.g. "1m") in ms, or null when unset or invalid. */
export function getSleepOverrideMs(env: Record<string, string | undefined> = process.env): number | null {
  return parseDurationMs(env.WORKFLOW_SLEEP_OVERRIDE);
}

/** The override replaces every durable sleep duration when set. */
export function resolveSleepMs(defaultMs: number, overrideMs: number | null): number {
  return overrideMs ?? defaultMs;
}

export type ReminderWait = {
  kind: Extract<EmailKind, "REMINDER_24H" | "REMINDER_1H">;
  /** Absolute wake time (ISO). Set when no override is active. */
  wakeAt: string | null;
  /** Relative sleep in ms. Set only when an override is active. */
  sleepMs: number | null;
};

/**
 * Reminder schedule. Without an override each reminder wakes at T-24h / T-1h and is dropped when
 * that moment is already past. With an override both reminders fire after `overrideMs` each, in order.
 */
export function planReminderWaits(i: { startsAt: string; now: string; overrideMs: number | null }): ReminderWait[] {
  if (i.overrideMs != null) {
    return [
      { kind: "REMINDER_24H", wakeAt: null, sleepMs: i.overrideMs },
      { kind: "REMINDER_1H", wakeAt: null, sleepMs: i.overrideMs },
    ];
  }
  const start = new Date(i.startsAt).getTime();
  const now = new Date(i.now).getTime();
  const out: ReminderWait[] = [];
  const t24 = start - REMINDER_24H_MS;
  const t1 = start - REMINDER_1H_MS;
  if (t24 > now) out.push({ kind: "REMINDER_24H", wakeAt: new Date(t24).toISOString(), sleepMs: null });
  if (t1 > now) out.push({ kind: "REMINDER_1H", wakeAt: new Date(t1).toISOString(), sleepMs: null });
  return out;
}
