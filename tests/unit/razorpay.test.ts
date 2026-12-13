import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLANS } from "@/lib/plans";
import {
  callProvider,
  findOrCreateProPlan,
  getRazorpay,
  PaymentProviderError,
  razorpayMode,
  verifyCheckoutSignature,
  verifyWebhookSignature,
  type PlanApi,
} from "@/lib/razorpay";

const hmac = (data: string, secret: string) => createHmac("sha256", secret).update(data).digest("hex");

const KEYS = ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "RAZORPAY_PLAN_ID_PRO", "RAZORPAY_WEBHOOK_SECRET", "FIXTURE_MODE"] as const;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
});
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  vi.restoreAllMocks();
});

describe("verifyWebhookSignature", () => {
  const body = '{"event":"subscription.activated"}';

  it("accepts a valid signature", () => {
    process.env.RAZORPAY_WEBHOOK_SECRET = "whsec";
    expect(verifyWebhookSignature(body, hmac(body, "whsec"))).toBe(true);
  });
  it("rejects a tampered body", () => {
    process.env.RAZORPAY_WEBHOOK_SECRET = "whsec";
    expect(verifyWebhookSignature(body + " ", hmac(body, "whsec"))).toBe(false);
  });
  it("rejects a signature made with another secret", () => {
    process.env.RAZORPAY_WEBHOOK_SECRET = "whsec";
    expect(verifyWebhookSignature(body, hmac(body, "other"))).toBe(false);
  });
  it("returns false, not a throw, for a wrong-length or non-hex signature", () => {
    process.env.RAZORPAY_WEBHOOK_SECRET = "whsec";
    expect(verifyWebhookSignature(body, "abc")).toBe(false);
    expect(verifyWebhookSignature(body, hmac(body, "whsec") + "00")).toBe(false);
    expect(verifyWebhookSignature(body, "zz".repeat(32))).toBe(false);
    expect(verifyWebhookSignature(body, "")).toBe(false);
  });
  it("returns false when the secret is missing, even for a signature made with an empty secret", () => {
    expect(verifyWebhookSignature(body, hmac(body, ""))).toBe(false);
  });
});

describe("verifyCheckoutSignature", () => {
  const i = { paymentId: "pay_1", subscriptionId: "sub_1" };

  it("signs paymentId|subscriptionId with the key secret", () => {
    process.env.RAZORPAY_KEY_SECRET = "keysecret";
    expect(verifyCheckoutSignature({ ...i, signature: hmac("pay_1|sub_1", "keysecret") })).toBe(true);
  });
  it("rejects the reversed order, other ids and garbage", () => {
    process.env.RAZORPAY_KEY_SECRET = "keysecret";
    expect(verifyCheckoutSignature({ ...i, signature: hmac("sub_1|pay_1", "keysecret") })).toBe(false);
    expect(verifyCheckoutSignature({ paymentId: "pay_2", subscriptionId: "sub_1", signature: hmac("pay_1|sub_1", "keysecret") })).toBe(false);
    expect(verifyCheckoutSignature({ ...i, signature: "short" })).toBe(false);
  });
  it("is false with no secret", () => {
    expect(verifyCheckoutSignature({ ...i, signature: hmac("pay_1|sub_1", "") })).toBe(false);
  });
});

describe("getRazorpay", () => {
  it("is null without keys and in fixture mode", () => {
    expect(getRazorpay()).toBeNull();
    process.env.RAZORPAY_KEY_ID = "rzp_test_x";
    process.env.RAZORPAY_KEY_SECRET = "s";
    process.env.RAZORPAY_PLAN_ID_PRO = "plan_1";
    expect(getRazorpay()).not.toBeNull();
    process.env.FIXTURE_MODE = "1";
    expect(getRazorpay()).toBeNull();
  });
});

describe("razorpayMode", () => {
  it("reads the key prefix", () => {
    expect(razorpayMode("rzp_test_abc")).toBe("test");
    expect(razorpayMode("rzp_live_abc")).toBe("live");
    expect(razorpayMode("nope")).toBeNull();
  });
});

describe("callProvider", () => {
  it("returns the value", async () => {
    await expect(callProvider("op", async () => 5)).resolves.toBe(5);
  });
  it("hides provider internals behind a generic error and logs them", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const thrown = await callProvider("op", () => Promise.reject({ statusCode: 400, error: { description: "secret detail" } })).catch((e) => e);
    expect(thrown).toBeInstanceOf(PaymentProviderError);
    expect(thrown.message).not.toContain("secret detail");
    expect(err).toHaveBeenCalledTimes(1);
  });
});

describe("findOrCreateProPlan", () => {
  const ours = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    period: "monthly",
    interval: 1,
    notes: { app: "recruiting-swarm", tier: "PRO" },
    item: { amount: PLANS.PRO.amountPaise, currency: "INR" },
    ...over,
  });

  function fake(pages: ReturnType<typeof ours>[][]) {
    const all = vi.fn(async ({ skip }: { count: number; skip: number }) => ({ items: pages[skip / 100] ?? [] }));
    const create = vi.fn(async () => ({ id: "plan_new" }));
    return { client: { plans: { all, create } } as PlanApi, all, create };
  }

  it("reuses a matching plan", async () => {
    const { client, create } = fake([[ours("plan_other", { notes: { app: "other" } }), ours("plan_mine")]]);
    await expect(findOrCreateProPlan(client)).resolves.toEqual({ planId: "plan_mine", created: false });
    expect(create).not.toHaveBeenCalled();
  });

  it("pages through all plans before creating", async () => {
    const filler = Array.from({ length: 100 }, (_, n) => ours(`plan_f${n}`, { notes: [] }));
    const { client, all, create } = fake([filler, [ours("plan_late")]]);
    await expect(findOrCreateProPlan(client)).resolves.toEqual({ planId: "plan_late", created: false });
    expect(all).toHaveBeenCalledTimes(2);
    expect(create).not.toHaveBeenCalled();
  });

  it.each([
    ["another amount", { item: { amount: 100, currency: "INR" } }],
    ["another currency", { item: { amount: PLANS.PRO.amountPaise, currency: "USD" } }],
    ["another period", { period: "yearly" }],
    ["another interval", { interval: 2 }],
    ["another tier", { notes: { app: "recruiting-swarm", tier: "TEAM" } }],
    ["no notes", { notes: [] }],
  ])("does not reuse a plan with %s", async (_label, over) => {
    const { client, create } = fake([[ours("plan_x", over)]]);
    await expect(findOrCreateProPlan(client)).resolves.toEqual({ planId: "plan_new", created: true });
    expect(create).toHaveBeenCalledWith({
      period: "monthly",
      interval: 1,
      item: expect.objectContaining({ amount: PLANS.PRO.amountPaise, currency: "INR" }),
      notes: { app: "recruiting-swarm", tier: "PRO" },
    });
  });

  it("creates when the account has no plans", async () => {
    const { client } = fake([[]]);
    await expect(findOrCreateProPlan(client)).resolves.toEqual({ planId: "plan_new", created: true });
  });
});
