import { z } from "zod";
import { fail, ok, withErrors } from "@/lib/api";
import { getRecruiterId } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { loadApplicationDTO } from "@/lib/serializers";

export const runtime = "nodejs";

const BodySchema = z.object({ attended: z.boolean() });

export const POST = withErrors(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const recruiterId = await getRecruiterId();
  if (!recruiterId) return fail("UNAUTHORIZED", "Unauthorized");
  const { id } = await params;
  const app = await prisma.application.findUnique({ where: { id }, include: { job: true } });
  if (!app || app.job.recruiterId !== recruiterId) return fail("NOT_FOUND", "Not found");

  const body = BodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return fail("VALIDATION_FAILED", "Expected { attended: boolean }");
  const target = body.data.attended ? "ATTENDED" : "NO_SHOW";

  if (app.stage === target) return ok(await loadApplicationDTO(id)); // idempotent
  if (app.stage !== "SCHEDULED") return fail("INVALID_STAGE", `Attendance can only be recorded from SCHEDULED (is ${app.stage})`);

  // Conditional update so a concurrent request cannot flip an already-recorded outcome.
  const res = await prisma.application.updateMany({ where: { id, stage: "SCHEDULED" }, data: { stage: target } });
  if (res.count === 0) {
    const current = await prisma.application.findUnique({ where: { id } });
    if (current?.stage !== target) return fail("CONFLICT", "Attendance was already recorded differently");
  }
  return ok(await loadApplicationDTO(id));
});
