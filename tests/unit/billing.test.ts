import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  getQuota: vi.fn(),
  subFindMany: vi.fn(),
  groupBy: vi.fn(),
  payFindMany: vi.fn(),
}));
vi.mock("@/lib/usage", () => ({ getQuota: m.getQuota }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    subscription: { findMany: m.subFindMany },
    usageEvent: { groupBy: m.groupBy },
    payment: { findMany: m.payFindMany },
  },
}));

import { applySubscription, fetchedStateTime, getBilling } from "@/lib/billing";

const quota = {
  tier: "PRO",
  limit: 1_000_000,
  used: 10,
  reserved: 0,
  remaining: 999_990,
  periodStart: "2026-12-01T00:00:00.000Z",
  periodEnd: "2027-01-01T00:00:00.000Z",
};

const day = 86_400_000;
const sub = (over: Record<string, unknown>) => ({
  id: "s",
  recruiterId: "r",
  status: "ACTIVE",
  currentStart: new Date(Date.now() - day),
  currentEnd: new Date(Date.now() + 29 * day),
  cancelAtPeriodEnd: false,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  process.env.RAZORPAY_PLAN_ID_PRO = "plan_ours";
  m.getQuota.mockResolvedValue({ ...quota, periodId: "per_1" });
  m.groupBy.mockResolvedValue([]);
  m.payFindMany.mockResolvedValue([]);
  m.subFindMany.mockResolvedValue([]);
});

describe("getBilling", () => {
  it("does not leak periodId and reports Free with no subscription", async () => {
    const dto = await getBilling("r");
    expect(dto.quota).toEqual(quota);
    expect(dto.quota).not.toHaveProperty("periodId");
    expect(dto.subscription).toBeNull();
    expect(dto.usageByOperation).toEqual({});
    expect(m.groupBy).toHaveBeenCalledWith(expect.objectContaining({ where: { usagePeriodId: "per_1" } }));
  });

  it("shows the subscription that grants Pro over a newer live one", async () => {
    m.subFindMany.mockResolvedValue([
      sub({ id: "new", status: "AUTHENTICATED", currentStart: null, currentEnd: null }),
      sub({ id: "paid", status: "ACTIVE", cancelAtPeriodEnd: true }),
    ]);
    const dto = await getBilling("r");
    expect(dto.subscription).toMatchObject({ status: "ACTIVE", cancelAtPeriodEnd: true });
  });

  it("falls back to the newest live subscription, and ignores terminal ones", async () => {
    m.subFindMany.mockResolvedValue([
      sub({ id: "dead", status: "CANCELLED", currentStart: null, currentEnd: null }),
      sub({ id: "halted", status: "HALTED" }),
    ]);
    expect((await getBilling("r")).subscription?.status).toBe("HALTED");
  });

  it("sums tokens per operation and maps payments", async () => {
    m.groupBy.mockResolvedValue([
      { operation: "PARSE", _sum: { inputTokens: 100, outputTokens: 20 } },
      { operation: "EMBED", _sum: { inputTokens: 5, outputTokens: null } },
    ]);
    m.payFindMany.mockResolvedValue([
      { id: "p1", amountPaise: 99900, currency: "INR", status: "captured", paidAt: new Date("2026-12-01T00:00:00Z") },
    ]);
    const dto = await getBilling("r");
    expect(dto.usageByOperation).toEqual({ PARSE: 120, EMBED: 5 });
    expect(dto.payments).toEqual([
      { id: "p1", amountPaise: 99900, currency: "INR", status: "captured", paidAt: "2026-12-01T00:00:00.000Z" },
    ]);
    expect(m.payFindMany).toHaveBeenCalledWith(expect.objectContaining({ take: 12, orderBy: { paidAt: "desc" } }));
  });

  it("reports checkoutEnabled from the keys", async () => {
    delete process.env.RAZORPAY_KEY_ID;
    expect((await getBilling("r")).checkoutEnabled).toBe(false);
  });
});

describe("applySubscription early exits", () => {
  const tx = { $queryRaw: vi.fn(), subscription: { createMany: vi.fn(), update: vi.fn() } };
  const asTx = tx as unknown as Parameters<typeof applySubscription>[0];

  it("ignores another plan without touching the database", async () => {
    const r = await applySubscription(asTx, { id: "sub_1", plan_id: "plan_other", status: "active" }, new Date());
    expect(r).toEqual({ applied: false, subscriptionId: null });
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it("ignores an unknown status", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const r = await applySubscription(asTx, { id: "sub_1", plan_id: "plan_ours", status: "weird" }, new Date());
    expect(r).toEqual({ applied: false, subscriptionId: null });
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it("ignores an unknown subscription without notes.recruiterId", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    tx.$queryRaw.mockResolvedValue([]);
    const r = await applySubscription(asTx, { id: "sub_1", plan_id: "plan_ours", status: "active", notes: [] }, new Date());
    expect(r).toEqual({ applied: false, subscriptionId: null });
    expect(tx.subscription.createMany).not.toHaveBeenCalled();
  });
});

describe("fetchedStateTime", () => {
  it("is whole seconds, 5 s before now", () => {
    const t = fetchedStateTime(new Date("2026-12-13T12:00:05.700Z"));
    expect(t.toISOString()).toBe("2026-12-13T12:00:00.000Z");
  });
});
