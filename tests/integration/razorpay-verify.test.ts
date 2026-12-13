import { createHmac, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const RUN = `itv${randomUUID().slice(0, 8)}`;
const RECRUITER = `${RUN}_rec`;
vi.mock("@/lib/auth", () => ({ getRecruiterId: async () => RECRUITER }));

import { POST as webhook } from "@/app/api/webhooks/razorpay/route";
import { POST as verify } from "@/app/api/billing/verify/route";
import { prisma } from "@/lib/prisma";
import { __setRazorpayForTests } from "@/lib/razorpay";

const PLAN = `plan_${RUN}`;
const WH_SECRET = "whsec_verify";
const KEY_SECRET = "keysecret_verify";
const ENV = { RAZORPAY_WEBHOOK_SECRET: WH_SECRET, RAZORPAY_PLAN_ID_PRO: PLAN, RAZORPAY_KEY_ID: "rzp_test_it", RAZORPAY_KEY_SECRET: KEY_SECRET };
const saved: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const [k, v] of Object.entries(ENV)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  delete process.env.FIXTURE_MODE;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  await prisma.subscription.deleteMany({ where: { recruiterId: RECRUITER } });
  await prisma.usagePeriod.deleteMany({ where: { recruiterId: RECRUITER } });
  await prisma.webhookEvent.deleteMany({ where: { id: { startsWith: RUN } } });
});
afterAll(async () => {
  __setRazorpayForTests(undefined);
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  vi.restoreAllMocks();
  await prisma.$disconnect();
});

describe("verify then webhook, same second", () => {
  it("an activated event stamped in the second verify ran still lands as ACTIVE", async () => {
    const subId = `sub_${RUN}`;
    await prisma.subscription.create({
      data: { recruiterId: RECRUITER, razorpaySubscriptionId: subId, razorpayPlanId: PLAN, status: "CREATED" },
    });
    __setRazorpayForTests({
      subscriptions: { fetch: async () => ({ id: subId, plan_id: PLAN, status: "authenticated", current_start: null, current_end: null }) },
    } as never);

    const at = Math.floor(Date.now() / 1000); // the second verify runs in (taken first: verify itself is slow)
    const paymentId = "pay_verify";
    const signature = createHmac("sha256", KEY_SECRET).update(`${paymentId}|${subId}`).digest("hex");
    const res = await verify(
      new Request("http://localhost/api/billing/verify", {
        method: "POST",
        body: JSON.stringify({ razorpay_payment_id: paymentId, razorpay_subscription_id: subId, razorpay_signature: signature }),
      }),
    );
    expect(res.status).toBe(200);
    expect((await prisma.subscription.findUnique({ where: { razorpaySubscriptionId: subId } }))?.status).toBe("AUTHENTICATED");

    const body = JSON.stringify({
      event: "subscription.activated",
      created_at: at,
      payload: { subscription: { entity: { id: subId, plan_id: PLAN, status: "active", current_start: at, current_end: at + 2_592_000 } } },
    });
    const wh = await webhook(
      new Request("http://localhost/api/webhooks/razorpay", {
        method: "POST",
        body,
        headers: { "x-razorpay-signature": createHmac("sha256", WH_SECRET).update(body).digest("hex"), "x-razorpay-event-id": `${RUN}_evt` },
      }),
    );
    expect(wh.status).toBe(200);
    expect((await prisma.subscription.findUnique({ where: { razorpaySubscriptionId: subId } }))?.status).toBe("ACTIVE");
  });
});
