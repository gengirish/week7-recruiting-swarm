import { createSign, generateKeyPairSync } from "node:crypto";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const { findUnique, findFirst, updateMany } = vi.hoisted(() => ({
  findUnique: vi.fn(),
  findFirst: vi.fn(),
  updateMany: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: { outreachEmail: { findUnique, findFirst, updateMany } } }));

import { POST } from "@/app/api/sendgrid/events/route";

let publicKeyB64: string;
let sign: (ts: string, body: string) => string;
let savedKey: string | undefined;

beforeAll(() => {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  publicKeyB64 = publicKey.export({ type: "spki", format: "der" }).toString("base64");
  sign = (ts, body) => {
    const s = createSign("sha256");
    s.update(ts + body);
    return s.sign(privateKey).toString("base64"); // DER signature, as SendGrid sends
  };
});

beforeEach(() => {
  savedKey = process.env.SENDGRID_WEBHOOK_PUBLIC_KEY;
  process.env.SENDGRID_WEBHOOK_PUBLIC_KEY = publicKeyB64;
  vi.clearAllMocks();
  findUnique.mockResolvedValue({ id: "e1" });
  findFirst.mockResolvedValue(null);
  updateMany.mockResolvedValue({ count: 1 });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  if (savedKey === undefined) delete process.env.SENDGRID_WEBHOOK_PUBLIC_KEY;
  else process.env.SENDGRID_WEBHOOK_PUBLIC_KEY = savedKey;
  vi.restoreAllMocks();
});

const nowSec = () => String(Math.floor(Date.now() / 1000));

function req(body: string, headers: Record<string, string | undefined>) {
  const h: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) if (v !== undefined) h[k] = v;
  return new Request("http://localhost/api/sendgrid/events", { method: "POST", body, headers: h });
}

function signed(events: unknown[], ts = nowSec()) {
  const body = JSON.stringify(events);
  return req(body, {
    "X-Twilio-Email-Event-Webhook-Signature": sign(ts, body),
    "X-Twilio-Email-Event-Webhook-Timestamp": ts,
  });
}

describe("POST /api/sendgrid/events", () => {
  it("returns 503 when the public key is unset", async () => {
    delete process.env.SENDGRID_WEBHOOK_PUBLIC_KEY;
    const res = await POST(signed([]));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ success: false, code: "NOT_CONFIGURED" });
  });

  it("returns 401 without signature headers", async () => {
    const res = await POST(req("[]", {}));
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: "INVALID_SIGNATURE" });
  });

  it("returns 401 on a bad signature", async () => {
    const ts = nowSec();
    const body = JSON.stringify([{ event: "open", emailId: "e1" }]);
    const res = await POST(
      req(body, {
        "X-Twilio-Email-Event-Webhook-Signature": sign(ts, body + " tampered"),
        "X-Twilio-Email-Event-Webhook-Timestamp": ts,
      }),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: "INVALID_SIGNATURE" });
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("returns 401 on garbage signature", async () => {
    const res = await POST(
      req("[]", {
        "X-Twilio-Email-Event-Webhook-Signature": "not-base64!!",
        "X-Twilio-Email-Event-Webhook-Timestamp": nowSec(),
      }),
    );
    expect(res.status).toBe(401);
  });

  it("rejects a validly signed but stale timestamp", async () => {
    const stale = String(Math.floor(Date.now() / 1000) - 11 * 60);
    const res = await POST(signed([{ event: "open", emailId: "e1" }], stale));
    expect(res.status).toBe(401);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("accepts a valid signature and maps delivered to DELIVERED", async () => {
    const res = await POST(signed([{ event: "delivered", emailId: "e1", sg_message_id: "abc.filter0" }]));
    expect(res.status).toBe(200);
    const arg = updateMany.mock.calls[0][0];
    expect(arg.where.id).toBe("e1");
    expect(arg.data).toEqual({ status: "DELIVERED" });
    // never downgrades: OPENED/DELIVERED are not in the allowed source statuses
    expect(arg.where.status.in).not.toContain("DELIVERED");
    expect(arg.where.status.in).not.toContain("OPENED");
  });

  it("maps open to OPENED, allowing DELIVERED as source but not OPENED", async () => {
    await POST(signed([{ event: "open", emailId: "e1" }]));
    const arg = updateMany.mock.calls[0][0];
    expect(arg.data).toEqual({ status: "OPENED" });
    expect(arg.where.status.in).toContain("DELIVERED");
    expect(arg.where.status.in).not.toContain("OPENED");
  });

  it("maps bounce and dropped to FAILED only from pre-delivery statuses", async () => {
    await POST(signed([{ event: "bounce", emailId: "e1" }, { event: "dropped", emailId: "e1" }]));
    for (const call of updateMany.mock.calls) {
      expect(call[0].data).toEqual({ status: "FAILED" });
      expect(call[0].where.status.in).not.toContain("DELIVERED");
      expect(call[0].where.status.in).not.toContain("OPENED");
    }
    expect(updateMany).toHaveBeenCalledTimes(2);
  });

  it("falls back to sg_message_id prefix when emailId is missing", async () => {
    findUnique.mockResolvedValue(null);
    findFirst.mockResolvedValue({ id: "e7" });
    await POST(signed([{ event: "delivered", sg_message_id: "msgprefix.recv0.abc" }]));
    expect(findFirst).toHaveBeenCalledWith({ where: { sendgridMessageId: "msgprefix" }, select: { id: true } });
    expect(updateMany.mock.calls[0][0].where.id).toBe("e7");
  });

  it("ignores unknown events and unknown emails", async () => {
    findUnique.mockResolvedValue(null);
    const res = await POST(signed([{ event: "click", emailId: "e1" }, { event: "open", emailId: "ghost" }]));
    expect(res.status).toBe(200);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("is idempotent: a replay that matches no rows is a no-op 200", async () => {
    updateMany.mockResolvedValue({ count: 0 });
    const res = await POST(signed([{ event: "open", emailId: "e1" }]));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.updated).toBe(0);
  });
});
