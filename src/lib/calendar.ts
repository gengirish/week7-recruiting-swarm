import { clerkClient } from "@clerk/nextjs/server";
import type { calendar_v3 } from "googleapis";
import { isCalendarConfigured, isClerkConfigured, isFixtureMode } from "@/lib/env";
import type { SettingsDTO } from "@/lib/dto";
import { logError, logEvent } from "@/lib/log";
import { findOpenSlotsFromBusy } from "@/lib/slots";
import type { BusyInterval, Slot, WorkingHours } from "@/lib/types";

const DAY_MS = 24 * 60 * 60_000;

type TokenInfo = { token: string; scopes: string[] };

/** The recruiter's calendar cannot be reached until someone changes the setup; retrying will not help. */
export class CalendarNotConnectedError extends Error {
  override name = "CalendarNotConnectedError";
}

const NO_TOKEN = "No Google account with a usable token; sign out and sign in with Google to connect it";

/** Clerk error codes that need a setup change. Anything else (outage, rate limit) is worth retrying. */
const CLERK_SETUP_ERRORS: Record<string, string> = {
  oauth_shared_credentials_token_retrieval_not_supported:
    "Clerk's Google connection uses shared development credentials, which cannot access calendars; set custom Google OAuth credentials in the Clerk Dashboard, then connect Google again",
  oauth_shared_credentials_stored_token_not_retrievable:
    "This Google account was linked before custom credentials were set up; connect Google again",
};

function clerkErrorCode(err: unknown): string | undefined {
  return (err as { errors?: { code?: string }[] } | null)?.errors?.[0]?.code;
}

/** Throws CalendarNotConnectedError when setup is missing; other Clerk errors pass through unchanged. */
async function requireGoogleToken(recruiterId: string): Promise<TokenInfo> {
  let first: { token: string; scopes?: string[] } | undefined;
  try {
    const client = await clerkClient();
    const res = await client.users.getUserOauthAccessToken(recruiterId, "google");
    // Clerk v7 returns a paginated { data, totalCount }; tolerate a bare array too.
    const list = Array.isArray(res) ? res : (res?.data ?? []);
    first = list.find((t) => !!t.token);
  } catch (err) {
    logError("calendar", "token_lookup_failed", err, { recruiterId, code: clerkErrorCode(err) });
    const problem = CLERK_SETUP_ERRORS[clerkErrorCode(err) ?? ""];
    if (problem) throw new CalendarNotConnectedError(problem);
    throw err;
  }
  if (!first) throw new CalendarNotConnectedError(NO_TOKEN);
  return { token: first.token, scopes: first.scopes ?? [] };
}

export async function getGoogleAccessToken(recruiterId: string): Promise<string | null> {
  return requireGoogleToken(recruiterId).then(
    (t) => t.token,
    () => null,
  );
}

export async function getCalendarStatus(recruiterId: string): Promise<SettingsDTO["calendar"]> {
  if (isFixtureMode()) return { connected: false, hasCalendarScope: false, scopes: [], mode: "fixture" };
  if (!isCalendarConfigured()) return { connected: false, hasCalendarScope: false, scopes: [], mode: "unconfigured" };
  let t: TokenInfo;
  try {
    t = await requireGoogleToken(recruiterId);
  } catch (err) {
    const problem = err instanceof CalendarNotConnectedError ? err.message : "Could not reach Clerk to check the Google connection";
    return { connected: false, hasCalendarScope: false, scopes: [], mode: "google", problem };
  }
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
  // Never treat a missing token as an empty calendar: that offers candidates slots we cannot book.
  const { token } = await requireGoogleToken(recruiterId);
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
  const { token } = await requireGoogleToken(i.recruiterId);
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
