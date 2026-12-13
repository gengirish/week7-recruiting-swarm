import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PLANS, RESERVE_TOKENS_PER_RESUME } from "@/lib/plans";
import { prisma } from "@/lib/prisma";
import { getQuota, recordUsage, releaseApplicationReservation, reserveTokens } from "@/lib/usage";

// Each test uses its own recruiterId and removes only the rows it made: other suites share this database.
const created: string[] = [];
const newRecruiter = () => {
  const id = `it-usage-${randomUUID()}`;
  created.push(id);
  return id;
};

afterEach(async () => {
  const ids = created.splice(0);
  if (ids.length === 0) return;
  await prisma.job.deleteMany({ where: { recruiterId: { in: ids } } }); // cascades to applications
  await prisma.candidate.deleteMany({ where: { name: { in: ids } } });
  await prisma.subscription.deleteMany({ where: { recruiterId: { in: ids } } });
  await prisma.usagePeriod.deleteMany({ where: { recruiterId: { in: ids } } }); // cascades to events
  vi.restoreAllMocks();
});

/** An application holding `reserved` tokens that were reserved on `periodId`. */
async function makeApplication(recruiterId: string, periodId: string, reserved: number) {
  const job = await prisma.job.create({ data: { recruiterId, title: "t", description: "d", requiredSkills: [] } });
  const candidate = await prisma.candidate.create({ data: { name: recruiterId, resumeBlobUrl: "blob://x" } });
  return prisma.application.create({
    data: { jobId: job.id, candidateId: candidate.id, reservedTokens: reserved, usagePeriodId: periodId },
  });
}

const rec = (recruiterId: string, applicationId: string | undefined, tokens: number, requestId: string = randomUUID()) =>
  recordUsage(
    { recruiterId, applicationId },
    { operation: "PARSE", model: "test", inputTokens: tokens - 100, outputTokens: 100, requestId },
  );

const period = (id: string) => prisma.usagePeriod.findUniqueOrThrow({ where: { id } });

describe("reserveTokens", () => {
  it("lets exactly five of twenty parallel 20,000 reservations through on Free", async () => {
    const r = newRecruiter();
    const results = await Promise.all(Array.from({ length: 20 }, () => reserveTokens(r, RESERVE_TOKENS_PER_RESUME)));
    expect(results.filter((x) => x.ok)).toHaveLength(5);
    const q = await getQuota(r);
    expect(q).toMatchObject({ tier: "FREE", limit: PLANS.FREE.tokensPerPeriod, reserved: 100_000, remaining: 0 });
    const refused = results.find((x) => !x.ok);
    expect(refused && !refused.ok && refused.quota.remaining).toBe(0);
  });
});

describe("getQuota", () => {
  it("creates one period when many first calls race", async () => {
    const r = newRecruiter();
    const quotas = await Promise.all(Array.from({ length: 15 }, () => getQuota(r)));
    expect(new Set(quotas.map((q) => q.periodId)).size).toBe(1);
    expect(await prisma.usagePeriod.count({ where: { recruiterId: r } })).toBe(1);
  });

  it("gives a Pro subscription the Pro limit and its own period", async () => {
    const r = newRecruiter();
    const free = await getQuota(r);
    const start = new Date(Date.now() - 5 * 86_400_000);
    const end = new Date(Date.now() + 25 * 86_400_000);
    await prisma.subscription.create({
      data: { recruiterId: r, razorpaySubscriptionId: `sub_${randomUUID()}`, razorpayPlanId: "plan_x", status: "ACTIVE", currentStart: start, currentEnd: end },
    });
    const pro = await getQuota(r);
    expect(pro.tier).toBe("PRO");
    expect(pro.limit).toBe(PLANS.PRO.tokensPerPeriod);
    expect(pro.periodStart).toBe(start.toISOString());
    expect(pro.periodEnd).toBe(end.toISOString());
    expect(pro.periodId).not.toBe(free.periodId);
    expect(pro.used).toBe(0);
    // 20 resumes fit on Pro where only 5 fit on Free.
    expect(await reserveTokens(r, 20 * RESERVE_TOKENS_PER_RESUME)).toEqual({ ok: true, periodId: pro.periodId });
  });

  it("follows a changed period end", async () => {
    const r = newRecruiter();
    const first = await getQuota(r);
    await prisma.usagePeriod.update({ where: { id: first.periodId }, data: { periodEnd: new Date(0) } });
    const again = await getQuota(r);
    expect(again.periodId).toBe(first.periodId);
    expect(again.periodEnd).toBe(first.periodEnd);
  });
});

describe("recordUsage", () => {
  it("counts a duplicate requestId once", async () => {
    const r = newRecruiter();
    const { periodId } = await getQuota(r);
    await Promise.all([rec(r, undefined, 1000, "same"), rec(r, undefined, 1000, "same"), rec(r, undefined, 1000, "same")]);
    expect(await prisma.usageEvent.count({ where: { recruiterId: r } })).toBe(1);
    expect((await period(periodId)).usedTokens).toBe(1000);
  });

  it("draws the reservation down, then release leaves nothing held and used equal to the events", async () => {
    const r = newRecruiter();
    const res = await reserveTokens(r, RESERVE_TOKENS_PER_RESUME);
    if (!res.ok) throw new Error("reserve failed");
    const app = await makeApplication(r, res.periodId, RESERVE_TOKENS_PER_RESUME);
    await rec(r, app.id, 5000);
    await rec(r, app.id, 7000);
    expect((await period(res.periodId)).reservedTokens).toBe(8000);
    await releaseApplicationReservation(app.id);
    const p = await period(res.periodId);
    const sum = (await prisma.usageEvent.findMany({ where: { recruiterId: r } })).reduce((s, e) => s + e.inputTokens + e.outputTokens, 0);
    expect(sum).toBe(12_000);
    expect(p.reservedTokens).toBe(0);
    expect(p.usedTokens).toBe(sum);
    expect((await prisma.application.findUniqueOrThrow({ where: { id: app.id } })).reservedTokens).toBe(0);
  });

  it("makes a second release a no-op", async () => {
    const r = newRecruiter();
    const a = await reserveTokens(r, RESERVE_TOKENS_PER_RESUME);
    const b = await reserveTokens(r, RESERVE_TOKENS_PER_RESUME); // another application's hold must survive
    if (!a.ok || !b.ok) throw new Error("reserve failed");
    const app = await makeApplication(r, a.periodId, RESERVE_TOKENS_PER_RESUME);
    await releaseApplicationReservation(app.id);
    await releaseApplicationReservation(app.id);
    await Promise.all([releaseApplicationReservation(app.id), releaseApplicationReservation(app.id)]);
    expect((await period(a.periodId)).reservedTokens).toBe(RESERVE_TOKENS_PER_RESUME);
  });

  it("sums concurrent calls for one application and never draws more than was reserved", async () => {
    const r = newRecruiter();
    const res = await reserveTokens(r, RESERVE_TOKENS_PER_RESUME);
    if (!res.ok) throw new Error("reserve failed");
    const app = await makeApplication(r, res.periodId, RESERVE_TOKENS_PER_RESUME);
    await Promise.all(Array.from({ length: 10 }, () => rec(r, app.id, 3000)));
    const p = await period(res.periodId);
    expect(p.usedTokens).toBe(30_000); // over the 20,000 held: admitted runs finish
    expect(p.reservedTokens).toBe(0);
    expect((await prisma.application.findUniqueOrThrow({ where: { id: app.id } })).reservedTokens).toBe(0);
    expect(await prisma.usageEvent.count({ where: { recruiterId: r } })).toBe(10);
  });

  it("charges the application's own period even after the recruiter moved to another", async () => {
    const r = newRecruiter();
    const first = await reserveTokens(r, RESERVE_TOKENS_PER_RESUME);
    if (!first.ok) throw new Error("reserve failed");
    const app = await makeApplication(r, first.periodId, RESERVE_TOKENS_PER_RESUME);
    await prisma.subscription.create({
      data: {
        recruiterId: r,
        razorpaySubscriptionId: `sub_${randomUUID()}`,
        razorpayPlanId: "plan_x",
        status: "ACTIVE",
        currentStart: new Date(Date.now() - 86_400_000),
        currentEnd: new Date(Date.now() + 29 * 86_400_000),
      },
    });
    const pro = await getQuota(r);
    expect(pro.periodId).not.toBe(first.periodId);
    await rec(r, app.id, 4000);
    expect((await period(first.periodId)).usedTokens).toBe(4000);
    expect((await period(pro.periodId)).usedTokens).toBe(0);
  });
});
