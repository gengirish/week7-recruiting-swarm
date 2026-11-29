import { fail, ok, withErrors } from "@/lib/api";
import { getRecruiterId } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { serializeJobDetail } from "@/lib/serializers";

export const runtime = "nodejs";

export const GET = withErrors(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const recruiterId = await getRecruiterId();
  if (!recruiterId) return fail("UNAUTHORIZED", "Unauthorized");
  const { id } = await params;
  const job = await prisma.job.findUnique({ where: { id } });
  if (!job || job.recruiterId !== recruiterId) return fail("NOT_FOUND", "Not found");
  return ok(await serializeJobDetail(job));
});
