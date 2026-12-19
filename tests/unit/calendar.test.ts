import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import freebusy from "../fixtures/google/freebusy.json";
import freebusyEmpty from "../fixtures/google/freebusy-empty.json";
import eventInsert from "../fixtures/google/event-insert.json";

const getUserOauthAccessToken = vi.fn();
const freebusyQuery = vi.fn();
const eventsInsert = vi.fn();
const eventsGet = vi.fn();
const setCredentials = vi.fn();
const googleLoaded = vi.fn();

vi.mock("@clerk/nextjs/server", () => ({
  clerkClient: async () => ({ users: { getUserOauthAccessToken } }),
}));

vi.mock("googleapis", () => {
  googleLoaded();
  return {
    google: {
      auth: {
        OAuth2: class {
          setCredentials = setCredentials;
        },
      },
      calendar: () => ({ freebusy: { query: freebusyQuery }, events: { insert: eventsInsert, get: eventsGet } }),
    },
  };
});

import {
  CalendarNotConnectedError,
  SlotTakenError,
  createInterviewEvent,
  findOpenSlots,
  getBusy,
  getCalendarStatus,
  getGoogleAccessToken,
  isSlotStillFree,
} from "@/lib/calendar";

const WH = { timezone: "Asia/Kolkata", startHour: 10, endHour: 18 };
const ENV_KEYS = ["FIXTURE_MODE", "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "CLERK_SECRET_KEY", "E2E_BYPASS_CLERK"];
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  vi.clearAllMocks();
  // The fixtures use fixed dates; without this, slots fall in the past and none are offered.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-29T00:00:00Z") });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function liveEnv() {
  delete process.env.FIXTURE_MODE;
  delete process.env.E2E_BYPASS_CLERK;
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_x";
  process.env.CLERK_SECRET_KEY = "sk_test_x";
}

describe("fixture mode", () => {
  beforeEach(() => {
    process.env.FIXTURE_MODE = "1";
  });

  it("never touches clerk or googleapis", async () => {
    const busy = await getBusy("u1", "2026-11-30T00:00:00Z", "2026-12-02T00:00:00Z");
    expect(busy.length).toBeGreaterThan(0);
    const slots = await findOpenSlots("u1", {
      rangeStart: "2026-11-30T00:00:00Z",
      rangeEnd: "2026-12-04T00:00:00Z",
      durationMin: 30,
      workingHours: WH,
    });
    expect(slots.length).toBeGreaterThan(0);
    await createInterviewEvent({
      recruiterId: "u1",
      slot: slots[0],
      summary: "s",
      description: "d",
      attendeeEmail: "a@b.c",
      attendeeName: "A",
      requestId: "req1",
    });
    expect(getUserOauthAccessToken).not.toHaveBeenCalled();
    expect(freebusyQuery).not.toHaveBeenCalled();
    expect(eventsInsert).not.toHaveBeenCalled();
    expect(setCredentials).not.toHaveBeenCalled();
  });

  it("canned busy is a daily lunch block that slots avoid", async () => {
    const slots = await findOpenSlots("u1", {
      rangeStart: "2026-11-30T00:00:00Z",
      rangeEnd: "2026-11-30T23:00:00Z",
      durationMin: 30,
      workingHours: WH,
      count: 100,
    });
    // lunch 12:00-13:00 IST = 06:30-07:30Z
    expect(slots.some((s) => s.start === "2026-11-30T06:30:00.000Z")).toBe(false);
    expect(slots.some((s) => s.start === "2026-11-30T07:30:00.000Z")).toBe(true);
    expect(await isSlotStillFree("u1", { start: "2026-11-30T06:30:00Z", end: "2026-11-30T07:00:00Z" })).toBe(false);
    expect(await isSlotStillFree("u1", { start: "2026-11-30T05:00:00Z", end: "2026-11-30T05:30:00Z" })).toBe(true);
  });

  it("returns deterministic fake event ids and meet url", async () => {
    const r = await createInterviewEvent({
      recruiterId: "u1",
      slot: { start: "2026-11-30T05:00:00Z", end: "2026-11-30T05:30:00Z" },
      summary: "s",
      description: "d",
      attendeeEmail: "a@b.c",
      attendeeName: "A",
      requestId: "req42",
    });
    expect(r.eventId).toBe("fixture_evt_req42");
    expect(r.meetUrl).toMatch(/^https:\/\/meet\.google\.com\/fix-ture-\d+$/);
  });

  it("reports fixture status", async () => {
    expect((await getCalendarStatus("u1")).mode).toBe("fixture");
  });
});

describe("unconfigured", () => {
  it("falls back to fixture data and reports unconfigured", async () => {
    delete process.env.FIXTURE_MODE;
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    delete process.env.CLERK_SECRET_KEY;
    expect((await getCalendarStatus("u1")).mode).toBe("unconfigured");
    expect((await getBusy("u1", "2026-11-30T00:00:00Z", "2026-12-01T00:00:00Z")).length).toBeGreaterThan(0);
    expect(getUserOauthAccessToken).not.toHaveBeenCalled();
  });
});

const googleError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

describe("google mode", () => {
  beforeEach(() => {
    liveEnv();
    // Default: no event from an earlier attempt, and an empty calendar.
    eventsGet.mockRejectedValue(googleError(404));
    freebusyQuery.mockResolvedValue({ data: freebusyEmpty });
  });

  it("reads the token from a paginated clerk response", async () => {
    getUserOauthAccessToken.mockResolvedValue({ data: [{ token: "tok_1", scopes: ["email"] }], totalCount: 1 });
    expect(await getGoogleAccessToken("u1")).toBe("tok_1");
    expect(getUserOauthAccessToken).toHaveBeenCalledWith("u1", "google");
  });

  it("returns null when no token or clerk throws", async () => {
    getUserOauthAccessToken.mockResolvedValue({ data: [], totalCount: 0 });
    expect(await getGoogleAccessToken("u1")).toBeNull();
    getUserOauthAccessToken.mockRejectedValue(new Error("boom"));
    expect(await getGoogleAccessToken("u1")).toBeNull();
  });

  describe("when the Google token is unavailable", () => {
    const range = ["2026-11-30T00:00:00Z", "2026-12-01T00:00:00Z"] as const;
    const clerkError = (code: string) => Object.assign(new Error("Bad Request"), { status: 400, errors: [{ code, message: code }] });

    it("getBusy throws instead of reporting an empty calendar", async () => {
      getUserOauthAccessToken.mockResolvedValue({ data: [], totalCount: 0 });
      await expect(getBusy("u1", ...range)).rejects.toBeInstanceOf(CalendarNotConnectedError);
      expect(freebusyQuery).not.toHaveBeenCalled();
    });

    it("names Clerk's shared credentials as the cause", async () => {
      getUserOauthAccessToken.mockRejectedValue(clerkError("oauth_shared_credentials_token_retrieval_not_supported"));
      await expect(getBusy("u1", ...range)).rejects.toThrow(/shared development credentials/);
      await expect(getBusy("u1", ...range)).rejects.toBeInstanceOf(CalendarNotConnectedError);
      const st = await getCalendarStatus("u1");
      expect(st.connected).toBe(false);
      expect(st.problem).toMatch(/shared development credentials/);
    });

    it("asks for a reconnect when the stored token predates custom credentials", async () => {
      getUserOauthAccessToken.mockRejectedValue(clerkError("oauth_shared_credentials_stored_token_not_retrievable"));
      await expect(getBusy("u1", ...range)).rejects.toThrow(/connect Google again/);
    });

    it("keeps other Clerk errors retryable", async () => {
      const outage = new Error("clerk down");
      getUserOauthAccessToken.mockRejectedValue(outage);
      await expect(getBusy("u1", ...range)).rejects.toBe(outage);
    });
  });

  it("reports calendar scope status", async () => {
    getUserOauthAccessToken.mockResolvedValue({
      data: [
        {
          token: "t",
          scopes: [
            "email",
            "https://www.googleapis.com/auth/calendar.events",
            "https://www.googleapis.com/auth/calendar.freebusy",
          ],
        },
      ],
    });
    const st = await getCalendarStatus("u1");
    expect(st).toMatchObject({ connected: true, hasCalendarScope: true, mode: "google" });
    expect(st.scopes).toHaveLength(3);

    // Only one of the two permissions was ticked: open slots cannot be read.
    getUserOauthAccessToken.mockResolvedValue({
      data: [{ token: "t", scopes: ["https://www.googleapis.com/auth/calendar.events"] }],
    });
    expect((await getCalendarStatus("u1")).hasCalendarScope).toBe(false);

    getUserOauthAccessToken.mockResolvedValue({ data: [{ token: "t", scopes: ["email"] }] });
    expect((await getCalendarStatus("u1")).hasCalendarScope).toBe(false);

    getUserOauthAccessToken.mockResolvedValue({ data: [] });
    expect(await getCalendarStatus("u1")).toMatchObject({ connected: false, hasCalendarScope: false });
  });

  it("queries freebusy on primary and maps busy intervals", async () => {
    getUserOauthAccessToken.mockResolvedValue({ data: [{ token: "tok_1", scopes: [] }] });
    freebusyQuery.mockResolvedValue({ data: freebusy });
    const busy = await getBusy("u1", "2026-11-30T00:00:00Z", "2026-12-05T00:00:00Z");
    expect(busy).toEqual(freebusy.calendars.primary.busy);
    expect(setCredentials).toHaveBeenCalledWith({ access_token: "tok_1" });
    expect(freebusyQuery).toHaveBeenCalledWith({
      requestBody: { timeMin: "2026-11-30T00:00:00Z", timeMax: "2026-12-05T00:00:00Z", items: [{ id: "primary" }] },
    });
  });

  it("getBusy throws when Google could not look up the calendar", async () => {
    getUserOauthAccessToken.mockResolvedValue({ data: [{ token: "t", scopes: [] }] });
    const range = ["2026-11-30T00:00:00Z", "2026-12-05T00:00:00Z"] as const;
    freebusyQuery.mockResolvedValue({ data: { calendars: { primary: { errors: [{ domain: "global", reason: "notFound" }], busy: [] } } } });
    await expect(getBusy("u1", ...range)).rejects.toThrow(/notFound/);
    freebusyQuery.mockResolvedValue({ data: { calendars: {} } });
    await expect(getBusy("u1", ...range)).rejects.toThrow(/could not return busy times/);
  });

  it("findOpenSlots avoids the real busy blocks", async () => {
    getUserOauthAccessToken.mockResolvedValue({ data: [{ token: "t", scopes: [] }] });
    freebusyQuery.mockResolvedValue({ data: freebusy });
    const slots = await findOpenSlots("u1", {
      rangeStart: "2026-11-30T00:00:00Z",
      rangeEnd: "2026-12-01T23:00:00Z",
      durationMin: 30,
      workingHours: WH,
      count: 200,
    });
    // 2026-12-01 is fully busy (10:00-18:00 IST)
    expect(slots.some((s) => s.start.startsWith("2026-12-01T0") || s.start.startsWith("2026-12-01T1"))).toBe(false);
  });

  it("creates an event with a meet conference request", async () => {
    getUserOauthAccessToken.mockResolvedValue({ data: [{ token: "tok_1", scopes: [] }] });
    eventsInsert.mockResolvedValue({ data: eventInsert });
    const slot = { start: "2026-11-30T05:00:00Z", end: "2026-11-30T05:30:00Z" };
    const r = await createInterviewEvent({
      recruiterId: "u1",
      slot,
      summary: "Interview",
      description: "desc",
      attendeeEmail: "cand@x.com",
      attendeeName: "Cand",
      requestId: "req9",
    });
    expect(r).toEqual({ eventId: "evt_real_123", meetUrl: "https://meet.google.com/abc-defg-hij" });
    const arg = eventsInsert.mock.calls[0][0];
    expect(arg.conferenceDataVersion).toBe(1);
    expect(arg.sendUpdates).toBe("all");
    expect(arg.requestBody.attendees).toEqual([{ email: "cand@x.com", displayName: "Cand" }]);
    expect(arg.requestBody.conferenceData.createRequest.requestId).toBe("req9");
    expect(arg.requestBody.conferenceData.createRequest.conferenceSolutionKey.type).toBe("hangoutsMeet");
  });

  it("falls back to the video entry point for the meet url", async () => {
    getUserOauthAccessToken.mockResolvedValue({ data: [{ token: "t", scopes: [] }] });
    eventsInsert.mockResolvedValue({
      data: { id: "e2", conferenceData: { entryPoints: [{ entryPointType: "video", uri: "https://meet.google.com/zzz" }] } },
    });
    const r = await createInterviewEvent({
      recruiterId: "u1",
      slot: { start: "a", end: "b" },
      summary: "s",
      description: "d",
      attendeeEmail: "e@x.com",
      attendeeName: "E",
      requestId: "r",
    });
    expect(r.meetUrl).toBe("https://meet.google.com/zzz");
  });

  describe("booking safely", () => {
    const input = {
      recruiterId: "u1",
      slot: { start: "2026-11-30T06:30:00Z", end: "2026-11-30T07:00:00Z" },
      summary: "s",
      description: "d",
      attendeeEmail: "e@x.com",
      attendeeName: "E",
      requestId: "cmxyz0123w",
    };
    beforeEach(() => {
      getUserOauthAccessToken.mockResolvedValue({ data: [{ token: "t", scopes: [] }] });
    });

    it("does not book a slot that became busy", async () => {
      freebusyQuery.mockResolvedValue({ data: freebusy }); // busy 06:30-07:30Z
      await expect(createInterviewEvent(input)).rejects.toBeInstanceOf(SlotTakenError);
      expect(eventsInsert).not.toHaveBeenCalled();
    });

    it("uses the same Google-valid event id on every attempt", async () => {
      eventsInsert.mockResolvedValue({ data: eventInsert });
      await createInterviewEvent(input);
      await createInterviewEvent(input);
      const [a, b] = eventsInsert.mock.calls.map((c) => c[0].requestBody.id);
      expect(a).toBe(b);
      expect(a).toMatch(/^[a-v0-9]{5,1024}$/);
      expect(eventsGet).toHaveBeenCalledWith({ calendarId: "primary", eventId: a });
    });

    it("a retry reuses the event already created, even though that event makes the slot busy", async () => {
      eventsGet.mockResolvedValue({ data: { ...eventInsert, status: "confirmed" } });
      freebusyQuery.mockResolvedValue({ data: freebusy });
      expect(await createInterviewEvent(input)).toEqual({ eventId: "evt_real_123", meetUrl: "https://meet.google.com/abc-defg-hij" });
      expect(eventsInsert).not.toHaveBeenCalled();
    });

    it("returns the other attempt's event when the insert conflicts", async () => {
      eventsGet.mockRejectedValueOnce(googleError(404)).mockResolvedValueOnce({ data: eventInsert });
      eventsInsert.mockRejectedValue(googleError(409));
      expect((await createInterviewEvent(input)).eventId).toBe("evt_real_123");
    });

    it("passes other Google errors through so the step retries", async () => {
      eventsGet.mockRejectedValue(googleError(500));
      await expect(createInterviewEvent(input)).rejects.toThrow("HTTP 500");
      expect(eventsInsert).not.toHaveBeenCalled();
    });
  });
});
