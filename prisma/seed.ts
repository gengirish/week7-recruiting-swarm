/**
 * Idempotent seed: upserts the two fixture jobs for the seed recruiter and
 * embeds each JD (best-effort). Run with `npm run db:seed`.
 */
import { readFileSync } from "fs";
import { join, resolve } from "path";
import { PrismaClient } from "@prisma/client";
import { E2E_RECRUITER_ID } from "../src/lib/env";
import { jobToEmbeddingText } from "../src/lib/embedding-text";
import { currentEmbeddingModel, embed } from "../src/lib/voyage";
import { setEmbedding } from "../src/lib/vector";

type JobFixture = {
  id: string;
  title: string;
  description: string;
  requiredSkills: string[];
  minYears: number;
};

async function main() {
  const recruiterId = process.env.SEED_RECRUITER_ID?.trim() || E2E_RECRUITER_ID;
  const jobs: JobFixture[] = JSON.parse(
    readFileSync(join(resolve(process.cwd()), "fixtures", "jobs.json"), "utf8"),
  );
  const prisma = new PrismaClient();
  const summary: string[] = [];

  try {
    for (const j of jobs) {
      const data = {
        recruiterId,
        title: j.title,
        description: j.description,
        requiredSkills: j.requiredSkills,
        minYears: j.minYears,
      };
      await prisma.job.upsert({ where: { id: j.id }, create: { id: j.id, ...data }, update: data });

      let embedded = false;
      let model = "";
      try {
        model = currentEmbeddingModel(); // read next to embed() so the stored tag matches the call
        const [vec] = await embed([jobToEmbeddingText(j)], "document");
        await setEmbedding("Job", j.id, vec, model);
        embedded = true;
      } catch (err) {
        console.warn(`[seed] embedding failed for ${j.id}:`, err instanceof Error ? err.message : err);
      }
      summary.push(`${j.id} "${j.title}" (embedding: ${embedded ? `ok, model ${model}` : "skipped"})`);
    }
  } finally {
    await prisma.$disconnect();
  }

  console.log(`[seed] recruiter ${recruiterId}: upserted ${summary.length} jobs`);
  for (const s of summary) console.log(`  - ${s}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
