import { fail, withErrors } from "@/lib/api";
import { getRecruiterId } from "@/lib/auth";
import { loadResume } from "@/lib/blob";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

/** Streams a candidate's resume PDF to the recruiter who owns one of the candidate's applications. */
export const GET = withErrors(async (_req: Request, { params }: { params: Promise<{ candidateId: string }> }) => {
  const recruiterId = await getRecruiterId();
  if (!recruiterId) return fail("UNAUTHORIZED", "Unauthorized");
  const { candidateId } = await params;

  const candidate = await prisma.candidate.findFirst({
    where: { id: candidateId, applications: { some: { job: { recruiterId } } } },
    select: { name: true, resumeBlobUrl: true },
  });
  if (!candidate) return fail("NOT_FOUND", "Not found");

  try {
    const bytes = await loadResume(candidate.resumeBlobUrl);
    const filename = `${candidate.name.replace(/[^A-Za-z0-9._-]/g, "_") || "resume"}.pdf`;
    return new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${filename}"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch {
    return fail("NOT_FOUND", "Not found");
  }
});
