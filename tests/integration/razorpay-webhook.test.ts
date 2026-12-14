import { createHmac, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/webhooks/razorpay/route";
import { getBilling } from "@/lib/billing";
import { prisma } from "@/lib/prisma";

// Runs against the local test database only (vitest.integration.config.mts). Every id carries RUN so
// cleanup touches nothing another test file created.
const RUN = `it${randomUUID().slice(0, 8)}`;
const PLAN = `plan_${RUN}`;
const SECRET = "whsec_integration";
const DAY = 86_400;
const NOW = Math.floor(Date.now() / 1000);

const saved: Record<string, string | undefined> = {};
const ENV = { RAZORPAY_WEBHOOK_SECRET: SECRET, RAZORPAY_PLAN_ID_PRO: PLAN, RAZORPAY_KEY_ID: "rzp_test_it", RAZORPAY_KEY_SECRET: "s" };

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
  await prisma.subscription.deleteMany({ where: { recruiterId: { startsWith: RUN } } }); // payments cascade
  await prisma.usagePeriod.deleteMany({ where: { recruiterId: { startsWith: RUN } } });
  await prisma.webhookEvent.deleteMany({ where: { id: { startsWith: RUN } } });
});

afterAll(async () => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  vi.restoreAllMocks();
  await prisma.$disconnect();
});

let counter = 0;
const uid = (label: string) => `${RUN}_${label}_${++counter}`;

type Opts = {
  recruiterId: string;
  subId: string;
  event: string;
  status: string;
  at: number; // created_at, unix seconds
  start?: number | null;
  end?: number | null;
  plan?: string;
  payment?: { id: string; amount?: number; status?: string; created_at?: number };
};

function payload(o: Opts) {
  return {
    event: o.event,
    created_at: o.at,
    payload: {
      subscription: {
        entity: {
          id: o.subId,
          plan_id: o.plan ?? PLAN,
          status: o.status,
          current_start: o.start ?? null,
          current_end: o.end ?? null,
          notes: { app: "recruiting-swarm", recruiterId: o.recruiterId },
        },
      },
      ...(o.payment
        ? {
            payment: {
              entity: {
                id: o.payment.id,
                amount: o.payment.amount ?? 99_900,
                currency: "INR",
                status: o.payment.status ?? "captured",
                created_at: o.payment.created_at ?? o.at,
              },
            },
          }
        : {}),
    },
  };
}

function deliver(eventId: string, o: Opts | string, signature?: string) {
  const body = typeof o === "string" ? o : JSON.stringify(payload(o));
  const sig = signature ?? createHmac("sha256", SECRET).update(body).digest("hex");
  return POST(
    new Request("http://localhost/api/webhooks/razorpay", {
      method: "POST",
      body,
      headers: { "x-razorpay-signature": sig, "x-razorpay-event-id": eventId },
    }),
  );
}

const getSub = (subId: string) => prisma.subscription.findUnique({ where: { razorpaySubscriptionId: subId } });
const countPayments = (paymentId: string) => prisma.payment.count({ where: { razorpayPaymentId: paymentId } });
const sec = (d: Date | null | undefined) => (d ? Math.floor(d.getTime() / 1000) : null);

describe("Razorpay webhook against Postgres", () => {
  it("activated creates the subscription as ACTIVE with Razorpay's dates", async () => {
    const recruiterId = uid("rec");
    const subId = uid("sub");
    const res = await deliver(uid("evt"), {
      recruiterId, subId, event: "subscription.activated", status: "active",
      at: NOW, start: NOW, end: NOW + 30 * DAY, payment: { id: uid("pay") },
    });
    expect(res.status).toBe(200);
    const sub = await getSub(subId);
    expect(sub).toMatchObject({ recruiterId, status: "ACTIVE", razorpayPlanId: PLAN, cancelAtPeriodEnd: false });
    expect(sec(sub?.currentStart)).toBe(NOW);
    expect(sec(sub?.currentEnd)).toBe(NOW + 30 * DAY);
    expect(sec(sub?.lastEventAt)).toBe(NOW);
  });

  it("getBilling reports Pro for that recruiter and hides the period id", async () => {
    const recruiterId = uid("rec");
    const subId = uid("sub");
    const payId = uid("pay");
    await deliver(uid("evt"), {
      recruiterId, subId, event: "subscription.charged", status: "active",
      at: NOW, start: NOW - DAY, end: NOW + 29 * DAY, payment: { id: payId },
    });
    const dto = await getBilling(recruiterId);
    expect(dto.quota.tier).toBe("PRO");
    expect(dto.quota).not.toHaveProperty("periodId");
    expect(dto.subscription?.status).toBe("ACTIVE");
    expect(dto.payments).toHaveLength(1);
    expect(dto.payments[0]).toMatchObject({ amountPaise: 99_900, currency: "INR", status: "captured" });
  });

  it("a duplicate event id has no second effect", async () => {
    const recruiterId = uid("rec");
    const subId = uid("sub");
    const eventId = uid("evt");
    const payId = uid("pay");
    const first: Opts = { recruiterId, subId, event: "subscription.charged", status: "active", at: NOW, start: NOW, end: NOW + 30 * DAY, payment: { id: payId } };
    expect((await deliver(eventId, first)).status).toBe(200);
    // Same id, a newer and different body: must be dropped as a duplicate.
    const second: Opts = { ...first, status: "halted", at: NOW + 60 };
    expect((await deliver(eventId, second)).status).toBe(200);
    expect((await getSub(subId))?.status).toBe("ACTIVE");
    expect(await countPayments(payId)).toBe(1);
    expect(await prisma.webhookEvent.count({ where: { id: eventId } })).toBe(1);
  });

  it("a replay under a new event id is harmless", async () => {
    const recruiterId = uid("rec");
    const subId = uid("sub");
    const payId = uid("pay");
    const o: Opts = { recruiterId, subId, event: "subscription.charged", status: "active", at: NOW, start: NOW, end: NOW + 30 * DAY, payment: { id: payId } };
    await deliver(uid("evt"), o);
    await deliver(uid("evt"), o);
    expect(await countPayments(payId)).toBe(1);
    expect(await prisma.subscription.count({ where: { razorpaySubscriptionId: subId } })).toBe(1);
    expect((await getSub(subId))?.status).toBe("ACTIVE");
  });

  it("cancelled, then a late older charged: stays CANCELLED but the payment is recorded", async () => {
    const recruiterId = uid("rec");
    const subId = uid("sub");
    const payId = uid("pay");
    const base = { recruiterId, subId };
    await deliver(uid("evt"), { ...base, event: "subscription.activated", status: "active", at: NOW - 100, start: NOW - 100, end: NOW + 30 * DAY });
    await deliver(uid("evt"), { ...base, event: "subscription.cancelled", status: "cancelled", at: NOW, start: NOW - 100, end: NOW + 30 * DAY });
    const late = await deliver(uid("evt"), {
      ...base, event: "subscription.charged", status: "active", at: NOW - 50, start: NOW - 50, end: NOW + 60 * DAY, payment: { id: payId },
    });
    expect(late.status).toBe(200);
    const sub = await getSub(subId);
    expect(sub?.status).toBe("CANCELLED");
    expect(sec(sub?.currentEnd)).toBe(NOW + 30 * DAY); // the stale event did not extend it
    expect(sub?.cancelAtPeriodEnd).toBe(false);
    expect(await countPayments(payId)).toBe(1);
  });

  it("a terminal status clears cancelAtPeriodEnd and keeps currentEnd", async () => {
    const recruiterId = uid("rec");
    const subId = uid("sub");
    await deliver(uid("evt"), { recruiterId, subId, event: "subscription.activated", status: "active", at: NOW - 10, start: NOW - 10, end: NOW + 30 * DAY });
    await prisma.subscription.update({ where: { razorpaySubscriptionId: subId }, data: { cancelAtPeriodEnd: true } });
    await deliver(uid("evt"), { recruiterId, subId, event: "subscription.completed", status: "completed", at: NOW, start: null, end: null });
    const sub = await getSub(subId);
    expect(sub).toMatchObject({ status: "COMPLETED", cancelAtPeriodEnd: false });
    expect(sec(sub?.currentEnd)).toBe(NOW + 30 * DAY);
  });

  it("same-second authenticated after activated stays ACTIVE", async () => {
    const recruiterId = uid("rec");
    const subId = uid("sub");
    const base = { recruiterId, subId, at: NOW };
    await deliver(uid("evt"), { ...base, event: "subscription.activated", status: "active", start: NOW, end: NOW + 30 * DAY });
    await deliver(uid("evt"), { ...base, event: "subscription.authenticated", status: "authenticated" });
    const sub = await getSub(subId);
    expect(sub?.status).toBe("ACTIVE");
    expect(sec(sub?.currentEnd)).toBe(NOW + 30 * DAY); // a null date never erases a stored one
  });

  it("same-second activated after authenticated upgrades it", async () => {
    const recruiterId = uid("rec");
    const subId = uid("sub");
    const base = { recruiterId, subId, at: NOW };
    await deliver(uid("evt"), { ...base, event: "subscription.authenticated", status: "authenticated" });
    await deliver(uid("evt"), { ...base, event: "subscription.activated", status: "active", start: NOW, end: NOW + 30 * DAY });
    expect((await getSub(subId))?.status).toBe("ACTIVE");
  });

  it("equal time and equal rank still applies (a refreshed current_end lands)", async () => {
    const recruiterId = uid("rec");
    const subId = uid("sub");
    const base = { recruiterId, subId, at: NOW, status: "active", start: NOW };
    await deliver(uid("evt"), { ...base, event: "subscription.activated", end: NOW + 30 * DAY });
    await deliver(uid("evt"), { ...base, event: "subscription.updated", end: NOW + 60 * DAY });
    expect(sec((await getSub(subId))?.currentEnd)).toBe(NOW + 60 * DAY);
  });

  it("pending -> halted -> active recovery", async () => {
    const recruiterId = uid("rec");
    const subId = uid("sub");
    const base = { recruiterId, subId, start: NOW - 30 * DAY, end: NOW };
    await deliver(uid("evt"), { ...base, event: "subscription.activated", status: "active", at: NOW - 40 * DAY });
    await deliver(uid("evt"), { ...base, event: "subscription.pending", status: "pending", at: NOW - 3 * DAY });
    expect((await getSub(subId))?.status).toBe("PENDING");
    await deliver(uid("evt"), { ...base, event: "subscription.halted", status: "halted", at: NOW - 2 * DAY });
    expect((await getSub(subId))?.status).toBe("HALTED");
    await deliver(uid("evt"), { ...base, event: "subscription.charged", status: "active", at: NOW - DAY, start: NOW - DAY, end: NOW + 29 * DAY, payment: { id: uid("pay") } });
    const sub = await getSub(subId);
    expect(sub?.status).toBe("ACTIVE");
    expect(sec(sub?.currentEnd)).toBe(NOW + 29 * DAY);
  });

  it("a renewal advances currentStart and currentEnd and adds a payment", async () => {
    const recruiterId = uid("rec");
    const subId = uid("sub");
    const pay1 = uid("pay");
    const pay2 = uid("pay");
    const t1 = NOW - 30 * DAY;
    await deliver(uid("evt"), { recruiterId, subId, event: "subscription.charged", status: "active", at: t1, start: t1, end: NOW, payment: { id: pay1 } });
    await deliver(uid("evt"), { recruiterId, subId, event: "subscription.charged", status: "active", at: NOW, start: NOW, end: NOW + 30 * DAY, payment: { id: pay2 } });
    const sub = await getSub(subId);
    expect(sec(sub?.currentStart)).toBe(NOW);
    expect(sec(sub?.currentEnd)).toBe(NOW + 30 * DAY);
    expect(await countPayments(pay1)).toBe(1);
    expect(await countPayments(pay2)).toBe(1);
  });

  it("entity.status 'resumed' is treated as ACTIVE", async () => {
    const recruiterId = uid("rec");
    const subId = uid("sub");
    await deliver(uid("evt"), { recruiterId, subId, event: "subscription.paused", status: "paused", at: NOW - 10, start: NOW - 20, end: NOW + DAY });
    await deliver(uid("evt"), { recruiterId, subId, event: "subscription.resumed", status: "resumed", at: NOW, start: NOW - 20, end: NOW + DAY });
    expect((await getSub(subId))?.status).toBe("ACTIVE");
  });

  it("an unknown status is ignored with 200", async () => {
    const recruiterId = uid("rec");
    const subId = uid("sub");
    const res = await deliver(uid("evt"), { recruiterId, subId, event: "subscription.updated", status: "mystery", at: NOW });
    expect(res.status).toBe(200);
    expect(await getSub(subId)).toBeNull();
  });

  it("another product's plan is ignored with 200", async () => {
    const recruiterId = uid("rec");
    const subId = uid("sub");
    const payId = uid("pay");
    const res = await deliver(uid("evt"), {
      recruiterId, subId, event: "subscription.charged", status: "active", at: NOW,
      start: NOW, end: NOW + DAY, plan: "plan_someone_else", payment: { id: payId },
    });
    expect(res.status).toBe(200);
    expect(await getSub(subId)).toBeNull();
    expect(await countPayments(payId)).toBe(0);
  });

  it("an unknown subscription without notes.recruiterId is ignored", async () => {
    const subId = uid("sub");
    const body = JSON.stringify({
      event: "subscription.activated",
      created_at: NOW,
      payload: { subscription: { entity: { id: subId, plan_id: PLAN, status: "active", notes: [] } } },
    });
    expect((await deliver(uid("evt"), body)).status).toBe(200);
    expect(await getSub(subId)).toBeNull();
  });

  it("a bad signature writes nothing", async () => {
    const recruiterId = uid("rec");
    const subId = uid("sub");
    const eventId = uid("evt");
    const o: Opts = { recruiterId, subId, event: "subscription.activated", status: "active", at: NOW, start: NOW, end: NOW + DAY, payment: { id: uid("pay") } };
    const res = await deliver(eventId, o, "0".repeat(64));
    expect(res.status).toBe(401);
    expect(await getSub(subId)).toBeNull();
    expect(await prisma.webhookEvent.count({ where: { id: eventId } })).toBe(0);
  });

  it("a failure inside the transaction leaves no WebhookEvent and returns 500; redelivery then succeeds", async () => {
    const recruiterId = uid("rec");
    const subId = uid("sub");
    const eventId = uid("evt");
    const payId = uid("pay");
    const o: Opts = { recruiterId, subId, event: "subscription.charged", status: "active", at: NOW, start: NOW, end: NOW + DAY, payment: { id: payId } };

    // A constraint that only this payment id trips, dropped again below. Other tests are unaffected.
    const guard = `${RUN}_block`;
    await prisma.$executeRawUnsafe(`ALTER TABLE "Payment" ADD CONSTRAINT "${guard}" CHECK ("razorpayPaymentId" <> '${payId}')`);
    try {
      const res = await deliver(eventId, o);
      expect(res.status).toBe(500);
      expect(await res.json()).toMatchObject({ success: false, code: "INTERNAL" });
      expect(await prisma.webhookEvent.count({ where: { id: eventId } })).toBe(0);
      expect(await getSub(subId)).toBeNull(); // the state change rolled back too
    } finally {
      await prisma.$executeRawUnsafe(`ALTER TABLE "Payment" DROP CONSTRAINT "${guard}"`);
    }

    const retry = await deliver(eventId, o);
    expect(retry.status).toBe(200);
    expect(await prisma.webhookEvent.count({ where: { id: eventId } })).toBe(1);
    expect((await getSub(subId))?.status).toBe("ACTIVE");
    expect(await countPayments(payId)).toBe(1);
  });

  it("10 concurrent deliveries of one event produce one payment and one subscription", async () => {
    const recruiterId = uid("rec");
    const subId = uid("sub");
    const eventId = uid("evt");
    const payId = uid("pay");
    const o: Opts = { recruiterId, subId, event: "subscription.charged", status: "active", at: NOW, start: NOW, end: NOW + 30 * DAY, payment: { id: payId } };
    const results = await Promise.all(Array.from({ length: 10 }, () => deliver(eventId, o)));
    expect(results.map((r) => r.status)).toEqual(Array(10).fill(200));
    expect(await countPayments(payId)).toBe(1);
    expect(await prisma.subscription.count({ where: { razorpaySubscriptionId: subId } })).toBe(1);
    expect(await prisma.webhookEvent.count({ where: { id: eventId } })).toBe(1);
  });

  it("concurrent first events (different ids) for one new subscription and payment do not error or duplicate", async () => {
    const recruiterId = uid("rec");
    const subId = uid("sub");
    const payId = uid("pay");
    const o: Opts = { recruiterId, subId, event: "subscription.charged", status: "active", at: NOW, start: NOW, end: NOW + 30 * DAY, payment: { id: payId } };
    const results = await Promise.all(Array.from({ length: 8 }, () => deliver(uid("evt"), o)));
    expect(results.map((r) => r.status)).toEqual(Array(8).fill(200));
    expect(await prisma.subscription.count({ where: { razorpaySubscriptionId: subId } })).toBe(1);
    expect(await countPayments(payId)).toBe(1);
    expect((await getSub(subId))?.status).toBe("ACTIVE");
  });
});
