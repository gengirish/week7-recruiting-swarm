import { clerkClient } from "@clerk/nextjs/server";
import type { calendar_v3 } from "googleapis";
import { isCalendarConfigured, isClerkConfigured, isFixtureMode } from "@/lib/env";
import type { SettingsDTO } from "@/lib/dto";
import { logError, logEvent } from "@/lib/log";
import { findOpenSlotsFromBusy } from "@/lib/slots";
import type { BusyInterval, Slot, WorkingHours } from "@/lib/types";

const DAY_MS = 24 * 60 * 60_000;

type TokenInfo = { token: string; scopes: string[] };

async function getGoogleToken(recruiterId: string): Promise<TokenInfo | null> {
  try {
    const client = await clerkClient();
    const res = await client.users.getUserOauthAccessToken(recruiterId, "google");
    // Clerk v7 returns a paginated { data, totalCount }; tolerate a bare array too.
    const list = Array.isArray(res) ? res : (res?.data ?? []);
    const first = list.find((t) => !!t.token);
    return first ? { token: first.token, scopes: first.scopes ?? [] } : null;
  } catch (err) {
    logError("calendar", "token_lookup_failed", err, { recruiterId });
    return null;
  }
}

export async function getGoogleAccessToken(recruiterId: string): Promise<string | null> {
  return (await getGoogleToken(recruiterId))?.token ?? null;
}

export async function getCalendarStatus(recruiterId: string): Promise<SettingsDTO["calendar"]> {
  if (isFixtureMode()) return { connected: false, hasCalendarScope: false, scopes: [], mode: "fixture" };
  if (!isCalendarConfigured()) return { connected: false, hasCalendarScope: false, scopes: [], mode: "unconfigured" };
  const t = await getGoogleToken(recruiterId);
  if (!t) return { connected: false, hasCalendarScope: false, scopes: [], mode: "google" };
  return {
    connected: true,
    hasCalendarScope: t.scopes.some((s) => s.includes("calendar")),
    scopes: t.scopes,
    mode: "google",
  };
}

/** Real Google is only used when Clerk is configured and fixture mode is off. */
const googleEnabled = () => isCalendarConfigured() && isClerkConfigured();

/** Canned busy list: a daily 12:00-13:00 IST (06:30-07:30Z) lunch for every day overlapping the range. */
function fixtureBusy(rangeStart: string, rangeEnd: string): BusyInterval[] {
  const from = Date.parse(rangeStart);
  const to = Date.parse(rangeEnd);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return [];
  const out: BusyInterval[] = [];
  const firstDay = Math.floor(from / DAY_MS) * DAY_MS - DAY_MS;
  for (let day = firstDay; day <= to && out.length < 400; day += DAY_MS) {
    const s = day + 6.5 * 60 * 60_000;
    const e = s + 60 * 60_000;
    if (e > from && s < to) out.push({ start: new Date(s).toISOString(), end: new Date(e).toISOString() });
  }
  return out;
}

async function googleCalendar(accessToken: string): Promise<calendar_v3.Calendar> {
  const { google } = await import("googleapis");
  const auth = new google.auth.OAuth2();
  auth.setCredentials({ access_token: accessToken });
  return google.calendar({ version: "v3", auth });
}

export async function getBusy(recruiterId: string, rangeStart: string, rangeEnd: string): Promise<BusyInterval[]> {
  if (!googleEnabled()) return fixtureBusy(rangeStart, rangeEnd);
  const token = await getGoogleAccessToken(recruiterId);
  if (!token) {
    logEvent("calendar", "no_google_token", { recruiterId });
    return [];
  }
  const cal = await googleCalendar(token);
  const res = await cal.freebusy.query({
    requestBody: { timeMin: rangeStart, timeMax: rangeEnd, items: [{ id: "primary" }] },
  });
  const busy = res.data.calendars?.primary?.busy ?? [];
  return busy.flatMap((b) => (b.start && b.end ? [{ start: b.start, end: b.end }] : []));
}

export async function findOpenSlots(
  recruiterId: string,
  i: { rangeStart: string; rangeEnd: string; durationMin: number; workingHours: WorkingHours; count?: number },
): Promise<Slot[]> {
  const busy = await getBusy(recruiterId, i.rangeStart, i.rangeEnd);
  return findOpenSlotsFromBusy({ ...i, busy });
}

export async function isSlotStillFree(recruiterId: string, slot: Slot): Promise<boolean> {
  const busy = await getBusy(recruiterId, slot.start, slot.end);
  const s = Date.parse(slot.start);
  const e = Date.parse(slot.end);
  return !busy.some((b) => s < Date.parse(b.end) && e > Date.parse(b.start));
}

function fixtureN(requestId: string): number {
  let h = 0;
  for (let k = 0; k < requestId.length; k++) h = (h * 31 + requestId.charCodeAt(k)) % 1000;
  return h;
}

export async function createInterviewEvent(i: {
  recruiterId: string;
  slot: Slot;
  summary: string;
  description: string;
  attendeeEmail: string;
  attendeeName: string;
  requestId: string;
}): Promise<{ eventId: string; meetUrl: string | null }> {
  if (!googleEnabled()) {
    const result = {
      eventId: `fixture_evt_${i.requestId}`,
      meetUrl: `https://meet.google.com/fix-ture-${fixtureN(i.requestId)}`,
    };
    logEvent("calendar", "event_fixture", { requestId: i.requestId, slot: i.slot });
    return result;
  }
  const token = await getGoogleAccessToken(i.recruiterId);
  if (!token) throw new Error("Recruiter has no Google access token; reconnect Google in settings");
  const cal = await googleCalendar(token);
  const res = await cal.events.insert({
    calendarId: "primary",
    conferenceDataVersion: 1,
    sendUpdates: "all",
    requestBody: {
      summary: i.summary,
      description: i.description,
      start: { dateTime: i.slot.start },
      end: { dateTime: i.slot.end },
      attendees: [{ email: i.attendeeEmail, displayName: i.attendeeName }],
      conferenceData: {
        createRequest: { requestId: i.requestId, conferenceSolutionKey: { type: "hangoutsMeet" } },
      },
    },
  });
  const ev = res.data;
  const meetUrl =
    ev.hangoutLink ?? ev.conferenceData?.entryPoints?.find((e) => e.entryPointType === "video")?.uri ?? null;
  return { eventId: ev.id ?? `unknown_${i.requestId}`, meetUrl };
}
