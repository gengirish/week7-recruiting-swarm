import { start } from "workflow/api";
import { fail, ok, withErrors } from "@/lib/api";
import { getRecruiterId } from "@/lib/auth";
import { logError } from "@/lib/log";
import { RESERVE_TOKENS_PER_RESUME } from "@/lib/plans";
import { prisma } from "@/lib/prisma";
import { loadApplicationDTO } from "@/lib/serializers";
import { quotaExceeded, releaseApplicationReservation, releasePeriodReservation, reserveTokens } from "@/lib/usage";
import { candidatePipeline } from "@/workflows/candidate-pipeline";

export const runtime = "nodejs";

export const POST = withErrors(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const recruiterId = await getRecruiterId();
  if (!recruiterId) return fail("UNAUTHORIZED", "Unauthorized");
  const { id } = await params;
  const app = await prisma.application.findUnique({ where: { id }, include: { job: true } });
  if (!app || app.job.recruiterId !== recruiterId) return fail("NOT_FOUND", "Not found");
  if (app.stage !== "FAILED") return fail("INVALID_STAGE", `Only FAILED applications can be retried (is ${app.stage})`);

  // The retry needs quota like a fresh upload. Reserve first, and hand it to the application in the same write as the reset.
  const reservation = await reserveTokens(recruiterId, RESERVE_TOKENS_PER_RESUME);
  if (!reservation.ok) return quotaExceeded(reservation.quota, RESERVE_TOKENS_PER_RESUME, "retry");

  // Conditional reset so two quick clicks start only one run.
  // A FAILED application should hold nothing, but a leftover reservation would be overwritten and leak. The reset
  // only matches the values we read, and only its winner gives the old hold back.
  const reset = await prisma.application.updateMany({
    where: { id, stage: "FAILED", reservedTokens: app.reservedTokens, usagePeriodId: app.usagePeriodId },
    data: {
      stage: "UPLOADED",
      failureReason: null,
      rejectionReason: null,
      workflowRunId: null,
      reservedTokens: RESERVE_TOKENS_PER_RESUME,
      usagePeriodId: reservation.periodId,
    },
  });
  if (reset.count === 0) {
    await releasePeriodReservation(reservation.periodId, RESERVE_TOKENS_PER_RESUME);
    return fail("CONFLICT", "Application is no longer FAILED");
  }
  if (app.usagePeriodId && app.reservedTokens > 0) await releasePeriodReservation(app.usagePeriodId, app.reservedTokens);
  // Stale interview / follow-up emails are cleared so the new run offers fresh slots; the draft step rewrites the INVITE.
  await prisma.interview.deleteMany({ where: { applicationId: id, status: { not: "BOOKED" } } });
  await prisma.outreachEmail.deleteMany({ where: { applicationId: id, kind: { not: "INVITE" } } });

  try {
    const run = await start(candidatePipeline, [id]);
    await prisma.application.update({ where: { id }, data: { workflowRunId: run.runId } });
  } catch (err) {
    logError("retry", "start_failed", err, { applicationId: id });
    await releaseApplicationReservation(id);
    await prisma.application.update({
      where: { id },
      data: { stage: "FAILED", failureReason: "Could not start the workflow run" },
    });
    return fail("WORKFLOW_START_FAILED", "Could not start the workflow run");
  }
  return ok(await loadApplicationDTO(id));
});
