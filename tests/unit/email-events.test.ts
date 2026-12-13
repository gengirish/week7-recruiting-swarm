import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { updateMany } = vi.hoisted(() => ({ updateMany: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { outreachEmail: { updateMany } } }));

import { POST } from "@/app/api/email/events/route";

// Real signatures checked by the real svix library; only the database is mocked.
const KEY = Buffer.from("test-webhook-signing-key-32bytes");
const MESSAGE_ID = "<abc123@email.amazonses.com>";
let saved: string | undefined;

beforeEach(() => {
  saved = process.env.AGENTMAIL_WEBHOOK_SECRET;
  process.env.AGENTMAIL_WEBHOOK_SECRET = `whsec_${KEY.toString("base64")}`;
  vi.clearAllMocks();
  updateMany.mockResolvedValue({ count: 1 });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  if (saved === undefined) delete process.env.AGENTMAIL_WEBHOOK_SECRET;
  else process.env.AGENTMAIL_WEBHOOK_SECRET = saved;
  vi.restoreAllMocks();
});

const post = (body: string, headers: Record<string, string> = {}) =>
  POST(new Request("http://localhost/api/email/events", { method: "POST", body, headers }));

function signedHeaders(body: string, ageSec = 0) {
  const ts = String(Math.floor(Date.now() / 1000) - ageSec);
  const sig = createHmac("sha256", KEY).update(`msg_1.${ts}.${body}`).digest("base64");
  return { "svix-id": "msg_1", "svix-timestamp": ts, "svix-signature": `v1,${sig}` };
}
const send = (payload: unknown, ageSec = 0) => {
  const body = JSON.stringify(payload);
  return post(body, signedHeaders(body, ageSec));
};
const event = (event_type: string, field: string) => ({
  type: "event",
  event_type,
  event_id: "evt_1",
  [field]: { inbox_id: "hr@example.com", thread_id: "t1", message_id: MESSAGE_ID, timestamp: "2026-12-01T00:00:00Z" },
});

describe("POST /api/email/events", () => {
  it("returns 503 when the secret is unset", async () => {
    delete process.env.AGENTMAIL_WEBHOOK_SECRET;
    const res = await post("{}");
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: "NOT_CONFIGURED" });
  });

  it("rejects missing, tampered and stale signatures", async () => {
    const payload = event("message.delivered", "delivery");
    const body = JSON.stringify(payload);
    for (const res of [await post(body), await post(`${body} `, signedHeaders(body)), await send(payload, 11 * 60)]) {
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ code: "INVALID_SIGNATURE" });
    }
    expect(updateMany).not.toHaveBeenCalled();
  });

  it.each([
    ["message.delivered", "delivery", "DELIVERED", ["DELIVERED", "OPENED"]],
    ["message.opened", "open", "OPENED", ["OPENED"]],
    ["message.bounced", "bounce", "FAILED", ["DELIVERED", "OPENED"]],
    ["message.rejected", "reject", "FAILED", ["DELIVERED", "OPENED"]],
  ])("maps %s without downgrading", async (type, field, status, neverFrom) => {
    const res = await send(event(type, field));
    expect(res.status).toBe(200);
    const { where, data } = updateMany.mock.calls[0][0];
    expect(where.providerMessageId).toBe(MESSAGE_ID);
    expect(data).toEqual({ status });
    for (const s of neverFrom) expect(where.status.in).not.toContain(s);
  });

  it("ignores other events, such as a candidate's reply", async () => {
    const res = await send(event("message.received", "message"));
    expect(res.status).toBe(200);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("accepts a replay, or mail this app did not send, as a no-op", async () => {
    updateMany.mockResolvedValue({ count: 0 });
    const res = await send(event("message.delivered", "delivery"));
    expect(res.status).toBe(200);
    expect((await res.json()).data.updated).toBe(0);
  });

  it("returns 500 on a database error so the event is sent again", async () => {
    updateMany.mockRejectedValue(new Error("db down"));
    expect((await send(event("message.delivered", "delivery"))).status).toBe(500);
  });
});
