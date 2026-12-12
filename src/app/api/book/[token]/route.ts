import { resumeHook } from "workflow/api";
import { fail, ok, withErrors } from "@/lib/api";
import { isSlotStillFree } from "@/lib/calendar";
import { logError, logEvent } from "@/lib/log";
import { prisma } from "@/lib/prisma";
import { parseSlots } from "@/lib/serializers";
import { BookingChoiceSchema } from "@/lib/types";

export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 409 ALREADY_BOOKED carrying the booked slot, so the page can show it instead of an error. */
const alreadyBooked = (start: Date, end: Date) =>
  fail("ALREADY_BOOKED", "This interview is already booked", {
    details: { booked: { start: start.toISOString(), end: end.toISOString() } },
  });

export const POST = withErrors(async (req: Request, { params }: { params: Promise<{ token: string }> }) => {
  const { token } = await params;
  if (!UUID_RE.test(token)) return fail("NOT_FOUND", "Not found");

  const choice = BookingChoiceSchema.safeParse(await req.json().catch(() => null));
  if (!choice.success) return fail("VALIDATION_FAILED", "Expected { slot: { start, end } }", { details: choice.error.issues });
  const { slot } = choice.data;

  const interview = await prisma.interview.findUnique({
    where: { bookingToken: token },
    include: { application: { include: { job: true } } },
  });
  if (!interview) return fail("NOT_FOUND", "Not found");

  // Replay guard: already booked -> 409 with the booked slot.
  if (interview.status === "BOOKED" && interview.startsAt && interview.endsAt) {
    return alreadyBooked(interview.startsAt, interview.endsAt);
  }
  if (interview.status === "EXPIRED" || interview.status === "CANCELLED") {
    return fail("LINK_EXPIRED", "This booking link has expired");
  }

  const offered = parseSlots(interview.offeredSlots);
  if (!offered.some((s) => s.start === slot.start && s.end === slot.end)) {
    return fail("SLOT_NOT_OFFERED", "That time is not one of the offered slots");
  }

  // If the calendar cannot be read, ask the candidate to try again: confirming blind could double-book.
  let free: boolean;
  try {
    free = await isSlotStillFree(interview.application.job.recruiterId, slot);
  } catch (err) {
    logError("book", "freebusy_failed", err, { interviewId: interview.id });
    return fail("CALENDAR_UNAVAILABLE", "We could not check the calendar just now. Please try again in a few minutes.");
  }
  if (!free) return fail("SLOT_TAKEN", "Sorry, that time was just taken. Please pick another slot.");

  try {
    await resumeHook(`booking:${token}`, { slot });
  } catch (err) {
    logError("book", "resume_failed", err, { token });
    // Hook is gone: another request got there first, or the invite window closed.
    const fresh = await prisma.interview.findUnique({ where: { bookingToken: token } });
    if (fresh?.status === "BOOKED" && fresh.startsAt && fresh.endsAt) {
      return alreadyBooked(fresh.startsAt, fresh.endsAt);
    }
    return fail("WORKFLOW_NOT_WAITING", "This booking link is no longer accepting selections");
  }
  logEvent("book", "slot_chosen", { interviewId: interview.id });
  return ok({ slot });
});
