import { resumeHook } from "workflow/api";
import { fail, ok, withErrors } from "@/lib/api";
import { getRecruiterId } from "@/lib/auth";
import { logError } from "@/lib/log";
import { textToHtml } from "@/lib/outreach";
import { prisma } from "@/lib/prisma";
import { ApprovalDecisionSchema } from "@/lib/types";

export const runtime = "nodejs";

export const POST = withErrors(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const recruiterId = await getRecruiterId();
  if (!recruiterId) return fail("UNAUTHORIZED", "Unauthorized");
  const { id } = await params;
  const app = await prisma.application.findUnique({ where: { id }, include: { job: true } });
  if (!app || app.job.recruiterId !== recruiterId) return fail("NOT_FOUND", "Not found");

  const parsed = ApprovalDecisionSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail("VALIDATION_FAILED", "Invalid decision payload", { details: parsed.error.issues });
  const decision = parsed.data;

  if (app.stage !== "DRAFTED") return fail("INVALID_STAGE", `Application is ${app.stage}, not awaiting approval`);

  if (decision.approve && (decision.editedBody !== undefined || decision.editedSubject !== undefined)) {
    const data: { subject?: string; bodyHtml?: string; draftedBy: string } = { draftedBy: "recruiter-edited" };
    if (decision.editedSubject?.trim()) data.subject = decision.editedSubject.trim();
    if (decision.editedBody?.trim()) data.bodyHtml = textToHtml(decision.editedBody);
    await prisma.outreachEmail.updateMany({ where: { applicationId: id, kind: "INVITE", status: "DRAFT" }, data });
  }

  try {
    await resumeHook(`approval:${id}`, decision);
  } catch (err) {
    logError("decision", "resume_failed", err, { applicationId: id });
    return fail("WORKFLOW_NOT_WAITING", "The workflow is not waiting for a decision (it may have already been resumed). Refresh and try again.");
  }
  return ok({ accepted: true });
});
