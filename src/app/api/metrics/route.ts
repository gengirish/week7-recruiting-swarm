import { fail, ok, withErrors } from "@/lib/api";
import { getRecruiterId } from "@/lib/auth";
import { getMetrics } from "@/lib/metrics";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

export const GET = withErrors(async (req: Request) => {
  const recruiterId = await getRecruiterId();
  if (!recruiterId) return fail("UNAUTHORIZED", "Unauthorized");
  const jobId = new URL(req.url).searchParams.get("jobId") || undefined;
  if (jobId) {
    const job = await prisma.job.findUnique({ where: { id: jobId }, select: { recruiterId: true } });
    if (!job || job.recruiterId !== recruiterId) return fail("NOT_FOUND", "Not found");
  }
  return ok(await getMetrics(recruiterId, jobId));
});
