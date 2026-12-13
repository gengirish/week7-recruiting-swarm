import { PrismaClient } from "@prisma/client";
import { applyBillingScenario, billingSeedAllowed, type ScenarioName } from "../../prisma/seed-billing";
import { E2E_RECRUITER_ID } from "../../src/lib/env";

export async function withDb<T>(fn: (db: PrismaClient) => Promise<T>): Promise<T> {
  const db = new PrismaClient();
  try {
    return await fn(db);
  } finally {
    await db.$disconnect();
  }
}

/** Puts the E2E recruiter in a known billing state. Only on a local database, like the seed. */
export async function setBillingState(name: ScenarioName) {
  if (!process.env.DATABASE_URL) return; // the specs skip themselves
  if (!billingSeedAllowed()) throw new Error("E2E changes billing data: set E2E_DATABASE_URL to a local database");
  await withDb(async (db) => {
    // Subscriptions created by an earlier run's signed webhooks.
    await db.subscription.deleteMany({
      where: { recruiterId: E2E_RECRUITER_ID, razorpaySubscriptionId: { startsWith: "sub_e2e_" } },
    });
    await applyBillingScenario(db, E2E_RECRUITER_ID, name);
  });
}
