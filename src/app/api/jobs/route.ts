import { z } from "zod";
import { fail, ok, withErrors } from "@/lib/api";
import { getRecruiterId } from "@/lib/auth";
import { jobToEmbeddingText } from "@/lib/embedding-text";
import { logError } from "@/lib/log";
import { prisma } from "@/lib/prisma";
import { listJobSummaries } from "@/lib/serializers";
import { setEmbedding } from "@/lib/vector";
import { currentEmbeddingModel, embed } from "@/lib/voyage";

export const runtime = "nodejs";

const CreateJobSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(20_000),
  requiredSkills: z.array(z.string().trim().min(1).max(80)).max(50),
  minYears: z.number().int().min(0).max(60),
});

export const GET = withErrors(async () => {
  const recruiterId = await getRecruiterId();
  if (!recruiterId) return fail("UNAUTHORIZED", "Unauthorized");
  return ok(await listJobSummaries(recruiterId));
});

export const POST = withErrors(async (req: Request) => {
  const recruiterId = await getRecruiterId();
  if (!recruiterId) return fail("UNAUTHORIZED", "Unauthorized");
  const body = CreateJobSchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return fail("VALIDATION_FAILED", body.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "), {
      details: body.error.issues,
    });

  const job = await prisma.job.create({ data: { ...body.data, recruiterId } });
  try {
    const model = currentEmbeddingModel(); // read next to embed() so the stored tag matches the call
    const [vec] = await embed([jobToEmbeddingText(body.data)], "document");
    await setEmbedding("Job", job.id, vec, model);
  } catch (err) {
    logError("jobs", "embed_failed", err, { jobId: job.id }); // best-effort: the pipeline embeds it later
  }
  return ok({ id: job.id }, 201);
});
