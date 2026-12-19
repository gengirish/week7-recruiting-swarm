import { clerkClient } from "@clerk/nextjs/server";
import type { calendar_v3 } from "googleapis";
import { isCalendarConfigured, isClerkConfigured, isFixtureMode } from "@/lib/env";
import type { SettingsDTO } from "@/lib/dto";
import { hasCalendarScopes } from "@/lib/google-connect";
import { logError, logEvent } from "@/lib/log";
import { findOpenSlotsFromBusy } from "@/lib/slots";
import type { BusyInterval, Slot, WorkingHours } from "@/lib/types";

const DAY_MS = 24 * 60 * 60_000;

type TokenInfo = { token: string; scopes: string[] };

/** The recruiter's calendar cannot be reached until someone changes the setup; retrying will not help. */
export class CalendarNotConnectedError extends Error {
  override name = "CalendarNotConnectedError";
}

/** The slot was free when offered but the calendar is busy now; retrying the same slot will not help. */
export class SlotTakenError extends Error {
  override name = "SlotTakenError";
}

const NO_TOKEN = "No Google account with a usable token; connect Google Calendar in Settings";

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
    hasCalendarScope: hasCalendarScopes(t.scopes),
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
  // Google reports a failed lookup inside a 200 response; reading that as "no busy times" would double-book.
  const primary = res.data.calendars?.primary;
  if (!primary || primary.errors?.length) {
    const reasons = primary?.errors?.map((e) => e.reason ?? "unknown").join(", ") || "no result for the primary calendar";
    throw new Error(`Google Calendar could not return busy times: ${reasons}`);
  }
  return (primary.busy ?? []).flatMap((b) => (b.start && b.end ? [{ start: b.start, end: b.end }] : []));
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

/** Same id for every attempt, so a retried step cannot create a second event. Hex fits Google's allowed characters (0-9, a-v). */
const eventIdFor = (requestId: string) => `iv${Buffer.from(requestId).toString("hex")}`;

function googleStatus(err: unknown): number {
  const e = err as { status?: number; code?: number | string; response?: { status?: number } } | null;
  return Number(e?.status ?? e?.response?.status ?? e?.code);
}

/** The event with this id, or null when it does not exist or was deleted. */
async function findEvent(cal: calendar_v3.Calendar, eventId: string): Promise<calendar_v3.Schema$Event | null> {
  try {
    const { data } = await cal.events.get({ calendarId: "primary", eventId });
    return data.status === "cancelled" ? null : data;
  } catch (err) {
    if (googleStatus(err) === 404) return null;
    throw err;
  }
}

function toEventResult(ev: calendar_v3.Schema$Event, eventId: string): { eventId: string; meetUrl: string | null } {
  const meetUrl =
    ev.hangoutLink ?? ev.conferenceData?.entryPoints?.find((e) => e.entryPointType === "video")?.uri ?? null;
  return { eventId: ev.id ?? eventId, meetUrl };
}

/**
 * Creates the event, or returns the one an earlier attempt with the same requestId already created.
 * Throws SlotTakenError when the calendar is now busy at that time.
 */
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
  const eventId = eventIdFor(i.requestId);

  // Look for our own event before checking free/busy: after a half-finished attempt, it is what makes the slot busy.
  const existing = await findEvent(cal, eventId);
  if (existing) return toEventResult(existing, eventId);
  if (!(await isSlotStillFree(i.recruiterId, i.slot))) {
    throw new SlotTakenError("The chosen time is no longer free on the recruiter's calendar; retry to offer new times");
  }

  const insert = {
    calendarId: "primary",
    conferenceDataVersion: 1,
    sendUpdates: "all",
    requestBody: {
      id: eventId,
      summary: i.summary,
      description: i.description,
      start: { dateTime: i.slot.start },
      end: { dateTime: i.slot.end },
      attendees: [{ email: i.attendeeEmail, displayName: i.attendeeName }],
      conferenceData: {
        createRequest: { requestId: i.requestId, conferenceSolutionKey: { type: "hangoutsMeet" } },
      },
    },
  };
  try {
    const res = await cal.events.insert(insert);
    return toEventResult(res.data, eventId);
  } catch (err) {
    // 409: a concurrent attempt created it between the lookup and the insert.
    const created = googleStatus(err) === 409 ? await findEvent(cal, eventId) : null;
    if (created) return toEventResult(created, eventId);
    throw err;
  }
}
