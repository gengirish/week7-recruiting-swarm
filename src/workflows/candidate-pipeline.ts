/**
 * Candidate pipeline (Vercel Workflow SDK).
 *
 * Every "use step" function takes only serialisable args (ids / ISO strings), re-reads the Application and
 * short-circuits with isAtOrPast (via shouldRunStep), so a replay or a duplicate run is idempotent.
 *
 * Hooks:  approval:<applicationId>  (ApprovalDecision)   created first, so the dashboard can resume it at any time
 *         booking:<bookingToken>    (BookingChoice)       raced against sleep(5d), twice (one FOLLOWUP in between)
 */
import { FatalError, createHook, sleep } from "workflow";
import { Prisma, type EmailKind } from "@prisma/client";
import { loadResume } from "@/lib/blob";
import { CalendarNotConnectedError, SlotTakenError, createInterviewEvent, findOpenSlots } from "@/lib/calendar";
import { appUrl, isEmailSetupMissing } from "@/lib/env";
import { currentEmbeddingModel, embed } from "@/lib/voyage";
import { jobToEmbeddingText, profileToEmbeddingText } from "@/lib/embedding-text";
import { extractProfile } from "@/lib/extract";
import { logError, logEvent } from "@/lib/log";
import { composeFollowupEmail, composeInviteHtml, composeReminderEmail, draftOutreach } from "@/lib/outreach";
import { createParseTrace } from "@/lib/parse-trace";
import { prisma } from "@/lib/prisma";
import { computeScore, matchSkills } from "@/lib/scoring";
import { sendOutreachEmail } from "@/lib/sendgrid";
import { judgeSkills } from "@/lib/skill-judge";
import { releaseApplicationReservation } from "@/lib/usage";
import {
  BOOKING_WAIT_MS,
  getSleepOverrideMs,
  planReminderWaits,
  resolveSleepMs,
  type ReminderWait,
} from "@/lib/sleep-config";
import {
  CandidateProfileSchema,
  ScoreBreakdownSchema,
  SlotSchema,
  type ApprovalDecision,
  type BookingChoice,
  type CandidateProfile,
  type Slot,
} from "@/lib/types";
import { cosineFit, embeddingModelOf, setEmbedding } from "@/lib/vector";
import { isDone, shouldRunStep, shouldSendFollowup, shouldSendReminder } from "@/workflows/guards";
import { z } from "zod";

const SCOPE = "pipeline";

// ---------------------------------------------------------------------------------------------
// Helpers (used from inside steps only)
// ---------------------------------------------------------------------------------------------

async function loadApp(applicationId: string) {
  const app = await prisma.application.findUnique({
    where: { id: applicationId },
    include: { candidate: true, job: true, interview: true },
  });
  if (!app) throw new FatalError(`Application ${applicationId} not found`);
  return app;
}

async function loadSettings(recruiterId: string) {
  const s = await prisma.recruiterSettings.findUnique({ where: { recruiterId } });
  return {
    timezone: s?.timezone ?? "Asia/Kolkata",
    workdayStartHour: s?.workdayStartHour ?? 10,
    workdayEndHour: s?.workdayEndHour ?? 18,
    interviewMinutes: s?.interviewMinutes ?? 30,
  };
}

const errMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Calendar setup problems and taken slots need a person, so fail the step at once instead of retrying. */
const failIfNotRetryable = (e: unknown): never => {
  throw e instanceof CalendarNotConnectedError || e instanceof SlotTakenError ? new FatalError(e.message) : e;
};

// ---------------------------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------------------------

async function loadSleepConfig(): Promise<{ overrideMs: number | null }> {
  "use step";
  return { overrideMs: getSleepOverrideMs() };
}

/** Step 1. Claude reads the PDF into a structured profile. */
async function parseResume(applicationId: string): Promise<void> {
  "use step";
  const app = await loadApp(applicationId);
  if (!shouldRunStep(app.stage, "PARSED")) return;

  const trace = createParseTrace();
  let profile: CandidateProfile;
  try {
    const bytes = await loadResume(app.candidate.resumeBlobUrl);
    trace.add({ lane: "pipeline", title: "Loaded the PDF", summary: `${Math.max(1, Math.round(bytes.length / 1024))} KB` });
    profile = await extractProfile(bytes, {
      filenameHint: app.candidate.name,
      trace,
      usage: { recruiterId: app.job.recruiterId, applicationId },
    });
  } catch (err) {
    // Keep the trace of a failed parse: that is when the recruiter most needs to see what happened.
    trace.add({ lane: "pipeline", title: "Parsing stopped", summary: "No profile saved", status: "error", text: errMessage(err) });
    await prisma.candidate
      .update({ where: { id: app.candidateId }, data: { parseTrace: trace.build() } })
      .catch((e: unknown) => logError(SCOPE, "trace_save_failed", e, { applicationId }));
    throw err;
  }
  trace.add({ lane: "pipeline", title: "Saved the profile", summary: "Ready for scoring" });
  // TODO: if a different Candidate with the same email already exists, merge/dedupe. For now just update this one.
  await prisma.$transaction([
    prisma.candidate.update({
      where: { id: app.candidateId },
      data: {
        name: profile.name,
        email: profile.email,
        phone: profile.phone,
        location: profile.location,
        skills: profile.skills,
        yearsExperience: profile.yearsExperience,
        summary: profile.summary,
        education: profile.education as unknown as Prisma.InputJsonValue,
        experience: profile.experience as unknown as Prisma.InputJsonValue,
        rawExtraction: profile as unknown as Prisma.InputJsonValue,
        parseSource: "claude",
        parseTrace: trace.build(),
      },
    }),
    prisma.application.update({ where: { id: app.id }, data: { stage: "PARSED", parsedAt: new Date() } }),
  ]);
  logEvent(SCOPE, "parsed", { applicationId });
}

/** Step 2. Embed the candidate, and the job if it has no embedding from the current model. */
async function embedCandidate(applicationId: string): Promise<void> {
  "use step";
  const app = await loadApp(applicationId);
  if (!shouldRunStep(app.stage, "SCORED")) return;
  const profile = profileFromRow(app.candidate);
  const texts = [profileToEmbeddingText(profile)];
  const model = currentEmbeddingModel();
  const jobStale = (await embeddingModelOf("Job", app.jobId)) !== model;
  if (jobStale) {
    texts.push(
      jobToEmbeddingText({
        title: app.job.title,
        description: app.job.description,
        requiredSkills: app.job.requiredSkills,
        minYears: app.job.minYears,
      }),
    );
  }
  const vecs = await embed(texts, "document", { recruiterId: app.job.recruiterId, applicationId });
  await setEmbedding("Candidate", app.candidateId, vecs[0], model);
  if (jobStale && vecs[1]) await setEmbedding("Job", app.jobId, vecs[1], model);
  logEvent(SCOPE, "embedded", { applicationId, model, jobEmbedded: jobStale });
}

/** Step 3. cosine + skill overlap -> fitScore. */
async function scoreFit(applicationId: string): Promise<void> {
  "use step";
  const app = await loadApp(applicationId);
  if (!shouldRunStep(app.stage, "SCORED")) return;
  const fit = await cosineFit(applicationId);
  if (!fit) throw new Error("Candidate and job have no embeddings from the same model; cannot score");
  const { missing } = matchSkills(app.candidate.skills, app.job.requiredSkills);
  const skillEvidence = await judgeSkills({
    profile: profileFromRow(app.candidate),
    missingSkills: missing,
    usage: { recruiterId: app.job.recruiterId, applicationId },
  });
  const breakdown = computeScore({
    cosine: fit.cosine,
    embeddingModel: fit.model,
    skillEvidence,
    candidateSkills: app.candidate.skills,
    requiredSkills: app.job.requiredSkills,
    yearsExperience: app.candidate.yearsExperience,
    minYears: app.job.minYears,
  });
  await prisma.application.update({
    where: { id: app.id },
    data: {
      stage: "SCORED",
      fitScore: breakdown.fitScore,
      skillMatch: breakdown as unknown as Prisma.InputJsonValue,
      scoredAt: new Date(),
    },
  });
  logEvent(SCOPE, "scored", { applicationId, fitScore: breakdown.fitScore, skillsByEvidence: breakdown.skillEvidence.length });
}

/** Step 4. Claude drafts the invite email. */
async function draftOutreachStep(applicationId: string): Promise<void> {
  "use step";
  const app = await loadApp(applicationId);
  if (!shouldRunStep(app.stage, "DRAFTED")) {
    await releaseApplicationReservation(applicationId); // a replayed run: give back anything still held
    return;
  }
  const profile = profileFromRow(app.candidate);
  const score = ScoreBreakdownSchema.parse(app.skillMatch);
  const draft = await draftOutreach({
    profile,
    job: { title: app.job.title, description: app.job.description },
    score,
    usage: { recruiterId: app.job.recruiterId, applicationId },
  });
  await prisma.$transaction([
    prisma.outreachEmail.upsert({
      where: { applicationId_kind: { applicationId, kind: "INVITE" } },
      create: { applicationId, kind: "INVITE", subject: draft.subject, bodyHtml: draft.bodyHtml, draftedBy: draft.source, status: "DRAFT" },
      update: { subject: draft.subject, bodyHtml: draft.bodyHtml, draftedBy: draft.source, status: "DRAFT" },
    }),
    prisma.application.update({ where: { id: app.id }, data: { stage: "DRAFTED", draftedAt: new Date() } }),
  ]);
  // The AI work is done: whatever is left of the admission reservation goes back to the quota.
  await releaseApplicationReservation(applicationId);
  logEvent(SCOPE, "drafted", { applicationId, draftedBy: draft.source });
}

async function readStage(applicationId: string) {
  "use step";
  return (await loadApp(applicationId)).stage;
}

async function rejectApplication(applicationId: string, reason: string): Promise<void> {
  "use step";
  const app = await loadApp(applicationId);
  if (app.stage === "REJECTED") return;
  if (!shouldRunStep(app.stage, "APPROVED")) return; // already approved or beyond: ignore a late rejection
  await prisma.application.update({ where: { id: app.id }, data: { stage: "REJECTED", rejectionReason: reason } });
  logEvent(SCOPE, "rejected", { applicationId });
}

async function approveApplication(applicationId: string): Promise<void> {
  "use step";
  const app = await loadApp(applicationId);
  if (!shouldRunStep(app.stage, "APPROVED")) return;
  await prisma.application.update({ where: { id: app.id }, data: { stage: "APPROVED", approvedAt: new Date() } });
  logEvent(SCOPE, "approved", { applicationId });
}

type Offer = { skip: boolean; bookingToken: string; interviewId: string };

/** Step 6a. Find open slots and create the Interview offer (idempotent). */
async function createOffer(applicationId: string): Promise<Offer> {
  "use step";
  const app = await loadApp(applicationId);
  if (!shouldRunStep(app.stage, "INVITED")) {
    return { skip: true, bookingToken: app.interview?.bookingToken ?? "", interviewId: app.interview?.id ?? "" };
  }
  if (!app.candidate.email) throw new FatalError("Candidate has no email address; cannot send an invite");
  if (app.interview && app.interview.status === "OFFERED") {
    return { skip: false, bookingToken: app.interview.bookingToken, interviewId: app.interview.id };
  }
  const settings = await loadSettings(app.job.recruiterId);
  const now = new Date();
  const slots = await findOpenSlots(app.job.recruiterId, {
    rangeStart: now.toISOString(),
    rangeEnd: new Date(now.getTime() + 7 * 86_400_000).toISOString(),
    durationMin: settings.interviewMinutes,
    workingHours: { timezone: settings.timezone, startHour: settings.workdayStartHour, endHour: settings.workdayEndHour },
    count: 3,
  }).catch(failIfNotRetryable);
  if (slots.length === 0) throw new FatalError("No open calendar slots in the next 7 days");
  const interview = await prisma.interview.upsert({
    where: { applicationId },
    create: { applicationId, offeredSlots: slots as unknown as Prisma.InputJsonValue, bookingToken: crypto.randomUUID(), status: "OFFERED" },
    update: { offeredSlots: slots as unknown as Prisma.InputJsonValue, status: "OFFERED", startsAt: null, endsAt: null },
  });
  logEvent(SCOPE, "offer_created", { applicationId, slots: slots.length });
  return { skip: false, bookingToken: interview.bookingToken, interviewId: interview.id };
}

/** Step 6b. Compose the invite (slots + booking link), send it, move to INVITED. */
async function sendInvite(applicationId: string): Promise<void> {
  "use step";
  const app = await loadApp(applicationId);
  if (!shouldRunStep(app.stage, "INVITED")) return;
  if (!app.interview) throw new FatalError("Interview offer missing");
  const email = await prisma.outreachEmail.findUnique({ where: { applicationId_kind: { applicationId, kind: "INVITE" } } });
  if (!email) throw new FatalError("Invite draft missing");
  const bookingUrl = `${appUrl()}/book/${app.interview.bookingToken}`;
  if (!email.bodyHtml.includes(bookingUrl)) {
    const settings = await loadSettings(app.job.recruiterId);
    const slots = z.array(SlotSchema).parse(app.interview.offeredSlots);
    await prisma.outreachEmail.update({
      where: { id: email.id },
      data: { bodyHtml: composeInviteHtml({ bodyHtml: email.bodyHtml, slots, bookingUrl, timezone: settings.timezone }) },
    });
  }
  const result = await sendOutreachEmail(email.id);
  if (result.status === "FAILED") {
    const reason = `Invite email was not sent: ${result.error ?? "unknown error"}`;
    throw isEmailSetupMissing() ? new FatalError(reason) : new Error(reason);
  }
  await prisma.application.update({ where: { id: app.id }, data: { stage: "INVITED", invitedAt: new Date() } });
  logEvent(SCOPE, "invited", { applicationId, skipped: result.skipped });
}

async function upsertAndSend(applicationId: string, kind: EmailKind, subject: string, bodyHtml: string): Promise<void> {
  const email = await prisma.outreachEmail.upsert({
    where: { applicationId_kind: { applicationId, kind } },
    create: { applicationId, kind, subject, bodyHtml, draftedBy: "system", status: "DRAFT" },
    update: {},
  });
  await sendOutreachEmail(email.id);
}

/** Booking timed out once: send the FOLLOWUP (only while still INVITED). */
async function sendFollowup(applicationId: string): Promise<void> {
  "use step";
  const app = await loadApp(applicationId);
  if (!shouldSendFollowup(app.stage) || !app.interview) return;
  const draft = composeFollowupEmail({
    candidateName: app.candidate.name,
    jobTitle: app.job.title,
    bookingUrl: `${appUrl()}/book/${app.interview.bookingToken}`,
  });
  await upsertAndSend(applicationId, "FOLLOWUP", draft.subject, draft.bodyHtml);
  logEvent(SCOPE, "followup_sent", { applicationId });
}

async function markExpired(applicationId: string): Promise<void> {
  "use step";
  const app = await loadApp(applicationId);
  if (!shouldSendFollowup(app.stage)) return;
  await prisma.$transaction([
    prisma.application.update({ where: { id: app.id }, data: { stage: "EXPIRED" } }),
    prisma.interview.updateMany({ where: { applicationId, status: "OFFERED" }, data: { status: "EXPIRED" } }),
  ]);
  logEvent(SCOPE, "expired", { applicationId });
}

/** Step 8. Create the Calendar event + Meet link, mark the interview BOOKED, stage SCHEDULED. */
async function bookInterview(applicationId: string, slot: Slot): Promise<{ startsAt: string; endsAt: string }> {
  "use step";
  const app = await loadApp(applicationId);
  const iv = app.interview;
  if (!iv) throw new FatalError("Interview offer missing");
  if (!shouldRunStep(app.stage, "SCHEDULED")) {
    if (iv.startsAt && iv.endsAt) return { startsAt: iv.startsAt.toISOString(), endsAt: iv.endsAt.toISOString() };
    throw new FatalError("Application is past SCHEDULED but the interview has no time");
  }
  const offered = z.array(SlotSchema).parse(iv.offeredSlots);
  if (!offered.some((s) => s.start === slot.start && s.end === slot.end)) {
    throw new FatalError("Chosen slot is not one of the offered slots");
  }
  if (!app.candidate.email) throw new FatalError("Candidate has no email address; cannot create an invite");
  const event = await createInterviewEvent({
    recruiterId: app.job.recruiterId,
    slot,
    summary: `Interview: ${app.candidate.name} for ${app.job.title}`,
    description: `Interview for the ${app.job.title} role.`,
    attendeeEmail: app.candidate.email,
    attendeeName: app.candidate.name,
    requestId: iv.id,
  }).catch(failIfNotRetryable);
  await prisma.$transaction([
    prisma.interview.update({
      where: { id: iv.id },
      data: {
        status: "BOOKED",
        startsAt: new Date(slot.start),
        endsAt: new Date(slot.end),
        googleEventId: event.eventId,
        meetUrl: event.meetUrl,
      },
    }),
    prisma.application.update({ where: { id: app.id }, data: { stage: "SCHEDULED", scheduledAt: new Date() } }),
  ]);
  logEvent(SCOPE, "scheduled", { applicationId, eventId: event.eventId });
  return { startsAt: slot.start, endsAt: slot.end };
}

async function planReminders(startsAt: string, overrideMs: number | null): Promise<ReminderWait[]> {
  "use step";
  return planReminderWaits({ startsAt, now: new Date().toISOString(), overrideMs });
}

/** Returns false (and sends nothing) when the application is no longer SCHEDULED. */
async function sendReminder(applicationId: string, kind: "REMINDER_24H" | "REMINDER_1H"): Promise<boolean> {
  "use step";
  const app = await loadApp(applicationId);
  if (!shouldSendReminder(app.stage) || !app.interview?.startsAt) return false;
  const settings = await loadSettings(app.job.recruiterId);
  const draft = composeReminderEmail({
    kind,
    candidateName: app.candidate.name,
    jobTitle: app.job.title,
    startsAt: app.interview.startsAt.toISOString(),
    timezone: settings.timezone,
    meetUrl: app.interview.meetUrl,
  });
  await upsertAndSend(applicationId, kind, draft.subject, draft.bodyHtml);
  logEvent(SCOPE, "reminder_sent", { applicationId, kind });
  return true;
}

/** Last-resort handler: lands the application in FAILED with a reason. */
async function markFailed(applicationId: string, reason: string): Promise<void> {
  "use step";
  const app = await prisma.application.findUnique({ where: { id: applicationId } });
  if (!app) return;
  await releaseApplicationReservation(applicationId); // also when already done: nothing will use it now
  if (isDone(app.stage)) return;
  await prisma.application.update({ where: { id: applicationId }, data: { stage: "FAILED", failureReason: reason.slice(0, 500) } });
  logError(SCOPE, "failed", reason, { applicationId });
}

function profileFromRow(c: {
  rawExtraction: Prisma.JsonValue;
  name: string;
  email: string | null;
  phone: string | null;
  location: string | null;
  summary: string | null;
  skills: string[];
  yearsExperience: number | null;
}): CandidateProfile {
  const parsed = CandidateProfileSchema.safeParse(c.rawExtraction);
  if (parsed.success) return parsed.data;
  return {
    name: c.name,
    email: c.email,
    phone: c.phone,
    location: c.location,
    summary: c.summary ?? "",
    skills: c.skills,
    yearsExperience: c.yearsExperience,
    education: [],
    experience: [],
  };
}

// ---------------------------------------------------------------------------------------------
// Workflow
// ---------------------------------------------------------------------------------------------

export async function candidatePipeline(applicationId: string) {
  "use workflow";

  // Created first so the dashboard can resume it as soon as the draft exists (no hook-not-found window).
  const approvalHook = createHook<ApprovalDecision>({ token: `approval:${applicationId}` });
  let bookingHook: ReturnType<typeof createHook<BookingChoice>> | null = null;

  try {
    const { overrideMs } = await loadSleepConfig();

    await parseResume(applicationId);
    await embedCandidate(applicationId);
    await scoreFit(applicationId);
    await draftOutreachStep(applicationId);

    // 5. Human approval gate.
    const stage = await readStage(applicationId);
    if (stage === "DRAFTED") {
      const decision = await approvalHook;
      if (!decision.approve) {
        await rejectApplication(applicationId, decision.reason);
        return { status: "REJECTED" as const };
      }
      await approveApplication(applicationId);
    } else if (isDone(stage)) {
      return { status: stage };
    }

    // 6. Propose slots and send the invite.
    const offer = await createOffer(applicationId);
    if (offer.skip && !offer.bookingToken) return { status: "SKIPPED" as const };
    bookingHook = createHook<BookingChoice>({ token: `booking:${offer.bookingToken}` });
    const choice = (async () => await bookingHook!)();
    if (!offer.skip) await sendInvite(applicationId);

    // 7. Wait for the candidate: 5d, one follow-up, 5d, then expire.
    const waitMs = resolveSleepMs(BOOKING_WAIT_MS, overrideMs);
    const timedOut = Symbol("timeout");
    const race = () => Promise.race([choice, sleep(waitMs).then(() => timedOut)]);
    let picked = await race();
    if (picked === timedOut) {
      await sendFollowup(applicationId);
      picked = await race();
    }
    if (picked === timedOut) {
      await markExpired(applicationId);
      return { status: "EXPIRED" as const };
    }

    // 8. Book it.
    const booked = await bookInterview(applicationId, (picked as BookingChoice).slot);

    // 9. Reminders (T-24h, T-1h).
    const waits = await planReminders(booked.startsAt, overrideMs);
    for (const w of waits) {
      if (w.sleepMs != null) await sleep(w.sleepMs);
      else if (w.wakeAt) await sleep(new Date(w.wakeAt));
      const sent = await sendReminder(applicationId, w.kind);
      if (!sent) break;
    }
    return { status: "SCHEDULED" as const };
  } catch (err) {
    await markFailed(applicationId, errMessage(err));
    return { status: "FAILED" as const, reason: errMessage(err) };
  } finally {
    approvalHook.dispose();
    bookingHook?.dispose();
  }
}
