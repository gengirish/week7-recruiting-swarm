import { createHmac } from "node:crypto";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  getRecruiterId: vi.fn(),
  getBilling: vi.fn(),
  applySubscription: vi.fn(),
  subFindMany: vi.fn(),
  subFindUnique: vi.fn(),
  subFindFirst: vi.fn(),
  subCreate: vi.fn(),
  subUpdateMany: vi.fn(),
  executeRaw: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getRecruiterId: m.getRecruiterId }));
vi.mock("@/lib/billing", async (orig) => ({
  ...(await orig<typeof import("@/lib/billing")>()), // keep the real fetchedStateTime
  getBilling: m.getBilling,
  applySubscription: m.applySubscription,
}));
vi.mock("@/lib/prisma", () => {
  const tx = {
    $executeRaw: m.executeRaw,
    subscription: { findMany: m.subFindMany, findUnique: m.subFindUnique, create: m.subCreate, updateMany: m.subUpdateMany },
  };
  return {
    prisma: {
      subscription: { findFirst: m.subFindFirst },
      $transaction: (cb: (t: typeof tx) => unknown) => cb(tx),
    },
  };
});

import { GET } from "@/app/api/billing/route";
import { POST as cancel } from "@/app/api/billing/cancel/route";
import { POST as checkout } from "@/app/api/billing/checkout/route";
import { POST as verify } from "@/app/api/billing/verify/route";
import { __setRazorpayForTests } from "@/lib/razorpay";

const ENV = ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "RAZORPAY_PLAN_ID_PRO", "FIXTURE_MODE"] as const;
let saved: Record<string, string | undefined>;

const rzp = {
  subscriptions: { fetch: vi.fn(), create: vi.fn(), cancel: vi.fn() },
};

const BILLING = { quota: {}, subscription: null, usageByOperation: {}, payments: [], checkoutEnabled: true };

beforeEach(() => {
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  delete process.env.FIXTURE_MODE;
  process.env.RAZORPAY_KEY_ID = "rzp_test_key";
  process.env.RAZORPAY_KEY_SECRET = "keysecret";
  process.env.RAZORPAY_PLAN_ID_PRO = "plan_pro";
  vi.clearAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  m.getRecruiterId.mockResolvedValue("rec_1");
  m.getBilling.mockResolvedValue(BILLING);
  m.applySubscription.mockResolvedValue({ applied: true, subscriptionId: "s1" });
  m.subFindMany.mockResolvedValue([]);
  m.subFindUnique.mockResolvedValue({ status: "ACTIVE" });
  m.executeRaw.mockResolvedValue(0);
  __setRazorpayForTests(rzp as never);
});
afterEach(() => {
  __setRazorpayForTests(undefined);
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  vi.restoreAllMocks();
});

const json = (res: Response) => res.json();
const post = (body?: unknown) =>
  new Request("http://localhost/api/billing/x", { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });

describe("GET /api/billing", () => {
  it("401 without a session", async () => {
    m.getRecruiterId.mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
  });
  it("returns the DTO", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect((await json(res)).data).toEqual(BILLING);
    expect(m.getBilling).toHaveBeenCalledWith("rec_1");
  });
});

describe("POST /api/billing/checkout", () => {
  it("401 without a session", async () => {
    m.getRecruiterId.mockResolvedValue(null);
    expect((await checkout()).status).toBe(401);
  });
  it("503 NOT_CONFIGURED without keys", async () => {
    delete process.env.RAZORPAY_KEY_SECRET;
    const res = await checkout();
    expect(res.status).toBe(503);
    expect(await json(res)).toMatchObject({ code: "NOT_CONFIGURED" });
  });
  it("409 ALREADY_SUBSCRIBED when a live subscription exists", async () => {
    m.subFindMany.mockResolvedValue([{ status: "ACTIVE", razorpayPlanId: "plan_pro", razorpaySubscriptionId: "sub_a" }]);
    const res = await checkout();
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ code: "ALREADY_SUBSCRIBED" });
    expect(rzp.subscriptions.create).not.toHaveBeenCalled();
  });
  it("a CANCELLED subscription does not block", async () => {
    m.subFindMany.mockResolvedValue([{ status: "CANCELLED", razorpayPlanId: "plan_pro", razorpaySubscriptionId: "sub_a" }]);
    rzp.subscriptions.create.mockResolvedValue({ id: "sub_new" });
    const res = await checkout();
    expect(res.status).toBe(200);
    expect((await json(res)).data).toEqual({ subscriptionId: "sub_new", keyId: "rzp_test_key" });
  });
  it("takes the per-recruiter advisory lock, creates and stores a subscription", async () => {
    rzp.subscriptions.create.mockResolvedValue({ id: "sub_new" });
    await checkout();
    expect(m.executeRaw).toHaveBeenCalledTimes(1);
    expect(m.executeRaw.mock.calls[0][0].join("?")).toContain("pg_advisory_xact_lock(hashtext(");
    expect(rzp.subscriptions.create).toHaveBeenCalledWith({
      plan_id: "plan_pro",
      total_count: 120,
      quantity: 1,
      customer_notify: 1,
      notes: { app: "recruiting-swarm", recruiterId: "rec_1" },
    });
    expect(m.subCreate).toHaveBeenCalledWith({
      data: { recruiterId: "rec_1", razorpaySubscriptionId: "sub_new", razorpayPlanId: "plan_pro", status: "CREATED" },
    });
  });
  it("reuses a CREATED subscription that Razorpay still reports as created", async () => {
    m.subFindMany.mockResolvedValue([
      { status: "CREATED", razorpayPlanId: "plan_old", razorpaySubscriptionId: "sub_old_plan" },
      { status: "CREATED", razorpayPlanId: "plan_pro", razorpaySubscriptionId: "sub_reuse" },
    ]);
    rzp.subscriptions.fetch.mockResolvedValue({ status: "created" });
    const res = await checkout();
    expect((await json(res)).data.subscriptionId).toBe("sub_reuse");
    expect(rzp.subscriptions.fetch).toHaveBeenCalledWith("sub_reuse");
    expect(rzp.subscriptions.create).not.toHaveBeenCalled();
  });
  it.each(["authenticated", "active", "pending", "halted", "paused"])(
    "syncs and returns 409 instead of creating a second subscription when Razorpay says %s",
    async (remoteStatus) => {
      m.subFindMany.mockResolvedValue([{ status: "CREATED", razorpayPlanId: "plan_pro", razorpaySubscriptionId: "sub_paid" }]);
      const entity = { id: "sub_paid", plan_id: "plan_pro", status: remoteStatus };
      rzp.subscriptions.fetch.mockResolvedValue(entity);
      m.subFindUnique.mockResolvedValue({ status: remoteStatus.toUpperCase() });
      const res = await checkout();
      expect(res.status).toBe(409);
      expect(await json(res)).toMatchObject({ code: "ALREADY_SUBSCRIBED" });
      expect(m.applySubscription.mock.calls[0][1]).toBe(entity);
      expect(rzp.subscriptions.create).not.toHaveBeenCalled();
    },
  );
  it("checks every local CREATED row, not just the newest", async () => {
    m.subFindMany.mockResolvedValue([
      { status: "CREATED", razorpayPlanId: "plan_pro", razorpaySubscriptionId: "sub_newer" },
      { status: "CREATED", razorpayPlanId: "plan_pro", razorpaySubscriptionId: "sub_older" },
    ]);
    rzp.subscriptions.fetch.mockImplementation(async (id: string) => ({ id, plan_id: "plan_pro", status: id === "sub_older" ? "active" : "created" }));
    m.subFindUnique.mockResolvedValue({ status: "ACTIVE" });
    expect((await checkout()).status).toBe(409);
    expect(rzp.subscriptions.create).not.toHaveBeenCalled();
  });
  it("creates a new subscription only when the remote one is terminal", async () => {
    m.subFindMany.mockResolvedValue([{ status: "CREATED", razorpayPlanId: "plan_pro", razorpaySubscriptionId: "sub_dead" }]);
    rzp.subscriptions.fetch.mockResolvedValue({ id: "sub_dead", plan_id: "plan_pro", status: "expired" });
    m.subFindUnique.mockResolvedValue({ status: "EXPIRED" });
    rzp.subscriptions.create.mockResolvedValue({ id: "sub_new" });
    expect((await json(await checkout())).data.subscriptionId).toBe("sub_new");
    expect(m.applySubscription).toHaveBeenCalledTimes(1);
  });
  it("502 PAYMENT_PROVIDER_ERROR without leaking internals", async () => {
    rzp.subscriptions.create.mockRejectedValue({ statusCode: 400, error: { description: "BAD_REQUEST: internal detail" } });
    const res = await checkout();
    expect(res.status).toBe(502);
    const body = await json(res);
    expect(body.code).toBe("PAYMENT_PROVIDER_ERROR");
    expect(JSON.stringify(body)).not.toContain("internal detail");
    expect(m.subCreate).not.toHaveBeenCalled();
  });
});

describe("POST /api/billing/verify", () => {
  const sig = (p: string, s: string) => createHmac("sha256", "keysecret").update(`${p}|${s}`).digest("hex");
  const good = { razorpay_payment_id: "pay_1", razorpay_subscription_id: "sub_1", razorpay_signature: sig("pay_1", "sub_1") };

  it("401 without a session", async () => {
    m.getRecruiterId.mockResolvedValue(null);
    expect((await verify(post(good))).status).toBe(401);
  });
  it("503 without keys", async () => {
    delete process.env.RAZORPAY_KEY_ID;
    expect((await verify(post(good))).status).toBe(503);
  });
  it("400 on a bad body", async () => {
    const res = await verify(post({ razorpay_payment_id: "x" }));
    expect(res.status).toBe(400);
    expect(await json(res)).toMatchObject({ code: "VALIDATION_FAILED" });
    expect((await verify(post())).status).toBe(400);
  });
  it("401 on a bad signature before touching the database", async () => {
    const res = await verify(post({ ...good, razorpay_signature: "0".repeat(64) }));
    expect(res.status).toBe(401);
    expect(await json(res)).toMatchObject({ code: "INVALID_SIGNATURE" });
    expect(m.subFindFirst).not.toHaveBeenCalled();
  });
  it("404 when the subscription is not this recruiter's", async () => {
    m.subFindFirst.mockResolvedValue(null);
    const res = await verify(post(good));
    expect(res.status).toBe(404);
    expect(await json(res)).toMatchObject({ code: "NO_SUBSCRIPTION" });
    expect(m.subFindFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { razorpaySubscriptionId: "sub_1", recruiterId: "rec_1" } }));
    expect(rzp.subscriptions.fetch).not.toHaveBeenCalled();
  });
  it("502 when Razorpay fails", async () => {
    m.subFindFirst.mockResolvedValue({ id: "s1" });
    rzp.subscriptions.fetch.mockRejectedValue(new Error("boom"));
    expect((await verify(post(good))).status).toBe(502);
    expect(m.applySubscription).not.toHaveBeenCalled();
  });
  it("applies the fetched entity with a timestamp taken before the fetch", async () => {
    m.subFindFirst.mockResolvedValue({ id: "s1" });
    const entity = { id: "sub_1", plan_id: "plan_pro", status: "active" };
    let fetchedAt = 0;
    rzp.subscriptions.fetch.mockImplementation(async () => {
      fetchedAt = Date.now();
      await new Promise((r) => setTimeout(r, 15));
      return entity;
    });
    const res = await verify(post(good));
    expect(res.status).toBe(200);
    expect((await json(res)).data).toEqual(BILLING);
    const [, applied, reportedAt] = m.applySubscription.mock.calls[0];
    expect(applied).toBe(entity);
    expect((reportedAt as Date).getTime()).toBeLessThanOrEqual(fetchedAt - 4000);
    expect((reportedAt as Date).getTime() % 1000).toBe(0);
  });
});

describe("POST /api/billing/cancel", () => {
  const entity = { id: "sub_1", plan_id: "plan_pro", status: "active" };

  it("401 without a session", async () => {
    m.getRecruiterId.mockResolvedValue(null);
    expect((await cancel()).status).toBe(401);
  });
  it("404 NO_SUBSCRIPTION without a live subscription", async () => {
    m.subFindFirst.mockResolvedValue(null);
    const res = await cancel();
    expect(res.status).toBe(404);
    expect(await json(res)).toMatchObject({ code: "NO_SUBSCRIPTION" });
  });
  it("ACTIVE: cancels at cycle end and stores cancelAtPeriodEnd", async () => {
    m.subFindFirst.mockResolvedValue({ id: "s1", razorpaySubscriptionId: "sub_1", status: "ACTIVE", cancelAtPeriodEnd: false });
    rzp.subscriptions.cancel.mockResolvedValue(entity);
    const res = await cancel();
    expect(res.status).toBe(200);
    expect(rzp.subscriptions.cancel).toHaveBeenCalledWith("sub_1", true);
    expect(m.applySubscription.mock.calls[0][1]).toBe(entity);
    expect((m.applySubscription.mock.calls[0][2] as Date).getTime() % 1000).toBe(0);
    expect(m.subUpdateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { cancelAtPeriodEnd: true } }));
  });
  it("other live statuses cancel immediately", async () => {
    m.subFindFirst.mockResolvedValue({ id: "s1", razorpaySubscriptionId: "sub_1", status: "HALTED", cancelAtPeriodEnd: false });
    rzp.subscriptions.cancel.mockResolvedValue({ ...entity, status: "cancelled" });
    await cancel();
    expect(rzp.subscriptions.cancel).toHaveBeenCalledWith("sub_1", false);
    expect(m.subUpdateMany).not.toHaveBeenCalled();
  });
  it("already scheduled is a 200 no-op", async () => {
    m.subFindFirst.mockResolvedValue({ id: "s1", razorpaySubscriptionId: "sub_1", status: "ACTIVE", cancelAtPeriodEnd: true });
    const res = await cancel();
    expect(res.status).toBe(200);
    expect(rzp.subscriptions.cancel).not.toHaveBeenCalled();
  });
  it("502 when Razorpay fails, and nothing is stored", async () => {
    m.subFindFirst.mockResolvedValue({ id: "s1", razorpaySubscriptionId: "sub_1", status: "ACTIVE", cancelAtPeriodEnd: false });
    rzp.subscriptions.cancel.mockRejectedValue({ statusCode: 500 });
    expect((await cancel()).status).toBe(502);
    expect(m.subUpdateMany).not.toHaveBeenCalled();
  });
});
