import { fail, ok, withErrors } from "@/lib/api";
import { getRecruiterId } from "@/lib/auth";
import type { ParseTraceDTO } from "@/lib/dto";
import { ParseTraceSchema } from "@/lib/parse-trace";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

export const GET = withErrors(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const recruiterId = await getRecruiterId();
  if (!recruiterId) return fail("UNAUTHORIZED", "Unauthorized");
  const { id } = await params;
  const app = await prisma.application.findUnique({
    where: { id },
    select: { job: { select: { recruiterId: true } }, candidate: { select: { parseTrace: true } } },
  });
  if (!app || app.job.recruiterId !== recruiterId) return fail("NOT_FOUND", "Not found");
  const trace = ParseTraceSchema.safeParse(app.candidate.parseTrace);
  const body: ParseTraceDTO = { trace: trace.success ? trace.data : null };
  return ok(body);
});
