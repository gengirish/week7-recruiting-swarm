import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ transaction: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: m.transaction } }));

import { POST } from "@/app/api/webhooks/razorpay/route";

const ENV = ["RAZORPAY_WEBHOOK_SECRET", "RAZORPAY_PLAN_ID_PRO"] as const;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  process.env.RAZORPAY_WEBHOOK_SECRET = "whsec";
  process.env.RAZORPAY_PLAN_ID_PRO = "plan_pro";
  vi.clearAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  vi.restoreAllMocks();
});

const sign = (body: string) => createHmac("sha256", "whsec").update(body).digest("hex");

function req(body: string, headers: Record<string, string | undefined>) {
  const h: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) if (v !== undefined) h[k] = v;
  return new Request("http://localhost/api/webhooks/razorpay", { method: "POST", body, headers: h });
}
function signed(payload: unknown, over: Record<string, string | undefined> = {}) {
  const body = JSON.stringify(payload);
  return req(body, { "x-razorpay-signature": sign(body), "x-razorpay-event-id": "evt_1", ...over });
}
const activated = {
  event: "subscription.activated",
  created_at: 1_800_000_000,
  payload: { subscription: { entity: { id: "sub_1", plan_id: "plan_pro", status: "active" } } },
};

describe("POST /api/webhooks/razorpay", () => {
  it("503 when the webhook secret is missing", async () => {
    delete process.env.RAZORPAY_WEBHOOK_SECRET;
    const res = await POST(signed(activated));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: "NOT_CONFIGURED" });
  });
  it("401 without or with a bad signature, and writes nothing", async () => {
    expect((await POST(req("{}", { "x-razorpay-event-id": "e" }))).status).toBe(401);
    const body = JSON.stringify(activated);
    const res = await POST(req(body + " ", { "x-razorpay-signature": sign(body), "x-razorpay-event-id": "e" }));
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: "INVALID_SIGNATURE" });
    expect(m.transaction).not.toHaveBeenCalled();
  });
  it("400 on a missing event id", async () => {
    const res = await POST(signed(activated, { "x-razorpay-event-id": undefined }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_FAILED" });
    expect(m.transaction).not.toHaveBeenCalled();
  });
  it("400 on a signed body that is not JSON or not an event", async () => {
    const bad = "not json";
    expect((await POST(req(bad, { "x-razorpay-signature": sign(bad), "x-razorpay-event-id": "e" }))).status).toBe(400);
    expect((await POST(signed({ hello: "world" }))).status).toBe(400);
  });
  it("200 and no transaction for events we do not handle or without a subscription", async () => {
    const other = { ...activated, event: "payment.captured" };
    expect((await POST(signed(other))).status).toBe(200);
    expect((await POST(signed({ ...activated, payload: {} }))).status).toBe(200);
    expect(m.transaction).not.toHaveBeenCalled();
  });
  it("500 when the transaction fails, so Razorpay retries", async () => {
    m.transaction.mockRejectedValue(new Error("db down"));
    const res = await POST(signed(activated));
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ code: "INTERNAL" });
  });
  it("200 when the transaction succeeds", async () => {
    m.transaction.mockResolvedValue({ duplicate: false, applied: true, paymentRecorded: false });
    expect((await POST(signed(activated))).status).toBe(200);
    expect(m.transaction).toHaveBeenCalledTimes(1);
  });
});
