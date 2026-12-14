/**
 * Idempotent seed. Run with `npm run db:seed`.
 * 1. Upserts the two fixture jobs for the seed recruiter and embeds each JD (best-effort).
 * 2. Creates one billing test account per scenario (local databases only, or SEED_BILLING=1).
 *    SEED_BILLING_SCENARIO=<name> also puts the seed recruiter in that state, to see it in the UI.
 */
import { readFileSync } from "fs";
import { join, resolve } from "path";
import { PrismaClient } from "@prisma/client";
import { E2E_RECRUITER_ID } from "../src/lib/env";
import { jobToEmbeddingText } from "../src/lib/embedding-text";
import { currentEmbeddingModel, embed } from "../src/lib/voyage";
import { setEmbedding } from "../src/lib/vector";
import { BILLING_SCENARIOS, applyBillingScenario, billingSeedAllowed, isScenarioName, type ScenarioName } from "./seed-billing";

type JobFixture = {
  id: string;
  title: string;
  description: string;
  requiredSkills: string[];
  minYears: number;
};

async function seedBilling(prisma: PrismaClient, recruiterId: string) {
  const chosen = process.env.SEED_BILLING_SCENARIO?.trim();
  if (chosen && !isScenarioName(chosen)) {
    throw new Error(`Unknown SEED_BILLING_SCENARIO "${chosen}". Use one of: ${Object.keys(BILLING_SCENARIOS).join(", ")}`);
  }
  if (!billingSeedAllowed()) {
    console.log("[seed] billing accounts skipped: DATABASE_URL is not local. Set SEED_BILLING=1 to create them anyway.");
    return;
  }
  const targets = (Object.keys(BILLING_SCENARIOS) as ScenarioName[]).map((name) => ({ id: `user_seed_${name}`, name }));
  if (chosen && isScenarioName(chosen)) targets.push({ id: recruiterId, name: chosen });
  console.log(`[seed] billing accounts:`);
  for (const t of targets) {
    const r = await applyBillingScenario(prisma, t.id, t.name);
    console.log(`  - ${t.id}: ${r.tier}, ${r.used} tokens used (${BILLING_SCENARIOS[t.name].about})`);
  }
}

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
    console.log(`[seed] recruiter ${recruiterId}: upserted ${summary.length} jobs`);
    for (const s of summary) console.log(`  - ${s}`);
    await seedBilling(prisma, recruiterId);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
