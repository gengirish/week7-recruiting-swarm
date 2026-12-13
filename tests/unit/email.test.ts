import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { send, client, findUnique, update } = vi.hoisted(() => ({
  send: vi.fn(),
  client: vi.fn(),
  findUnique: vi.fn(),
  update: vi.fn(),
}));
vi.mock("agentmail", () => ({
  AgentMailClient: class {
    inboxes = { messages: { send } };
    constructor(options: unknown) {
      client(options);
    }
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: { outreachEmail: { findUnique, update } } }));

import { sendEmail, sendOutreachEmail } from "@/lib/email";

const ENV_KEYS = ["FIXTURE_MODE", "AGENTMAIL_API_KEY", "AGENTMAIL_INBOX"];
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  vi.clearAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  vi.restoreAllMocks();
});

function live() {
  delete process.env.FIXTURE_MODE;
  process.env.AGENTMAIL_API_KEY = "am_test";
  process.env.AGENTMAIL_INBOX = "hr@example.com";
}

describe("sendEmail", () => {
  it.each(["AGENTMAIL_API_KEY", "AGENTMAIL_INBOX"])("returns FAILED with the reason when %s is missing", async (key) => {
    live();
    delete process.env[key];
    const r = await sendEmail({ to: "a@b.c", subject: "Hi", html: "<p>x</p>" });
    expect(r.status).toBe("FAILED");
    expect(r.error).toMatch(/Email is not set up/);
    expect(send).not.toHaveBeenCalled();
    expect(client).not.toHaveBeenCalled();
  });

  it("returns LOGGED in fixture mode even with keys set", async () => {
    live();
    process.env.FIXTURE_MODE = "1";
    expect((await sendEmail({ to: "a@b.c", subject: "Hi", html: "x" })).status).toBe("LOGGED");
    expect(send).not.toHaveBeenCalled();
  });

  it("sends from the configured inbox and returns the message id", async () => {
    live();
    send.mockResolvedValue({ messageId: "msg123", threadId: "t1" });
    const r = await sendEmail({ to: "a@b.c", subject: "Hi", html: "<p>x</p>", idempotencyKey: "k1" });
    expect(r).toEqual({ status: "SENT", messageId: "msg123" });
    expect(client).toHaveBeenCalledWith({ apiKey: "am_test" });
    expect(send).toHaveBeenCalledWith(
      "hr@example.com",
      { to: ["a@b.c"], subject: "Hi", html: "<p>x</p>" },
      expect.objectContaining({ headers: { "Idempotency-Key": "k1" } }),
    );
  });

  it("never throws: returns FAILED with the error", async () => {
    live();
    send.mockRejectedValue(new Error("403 Forbidden"));
    const r = await sendEmail({ to: "a@b.c", subject: "Hi", html: "x" });
    expect(r.status).toBe("FAILED");
    expect(r.messageId).toBeNull();
    expect(r.error).toContain("403");
  });

  it("includes the provider's own explanation in the error", async () => {
    live();
    const body = { name: "MessageRejectedError", message: "Recipient is on the block list" };
    send.mockRejectedValue(Object.assign(new Error("ForbiddenError\nStatus code: 403"), { statusCode: 403, body }));
    const r = await sendEmail({ to: "a@b.c", subject: "Hi", html: "x" });
    expect(r.error).toBe("AgentMail 403: Recipient is on the block list");
  });
});

describe("sendOutreachEmail", () => {
  const row = (over: Record<string, unknown> = {}) => ({
    id: "e1",
    status: "DRAFT",
    subject: "Subj",
    bodyHtml: "<p>b</p>",
    application: { candidate: { email: "cand@x.com" } },
    ...over,
  });

  it.each(["SENT", "LOGGED", "DELIVERED", "OPENED"])("skips when already %s", async (status) => {
    findUnique.mockResolvedValue(row({ status }));
    const r = await sendOutreachEmail("e1");
    expect(r).toEqual({ status, skipped: true });
    expect(update).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("marks FAILED when the candidate has no email", async () => {
    findUnique.mockResolvedValue(row({ application: { candidate: { email: null } } }));
    const r = await sendOutreachEmail("e1");
    expect(r).toEqual({ status: "FAILED", skipped: false, error: "Candidate has no email address" });
    expect(update).toHaveBeenCalledWith({ where: { id: "e1" }, data: { status: "FAILED" } });
  });

  it("records SENT + message id + sentAt", async () => {
    live();
    send.mockResolvedValue({ messageId: "m9", threadId: "t1" });
    findUnique.mockResolvedValue(row());
    const r = await sendOutreachEmail("e1");
    expect(r).toEqual({ status: "SENT", skipped: false });
    const data = update.mock.calls[0][0].data;
    expect(data.status).toBe("SENT");
    expect(data.providerMessageId).toBe("m9");
    expect(data.sentAt).toBeInstanceOf(Date);
  });

  it("records FAILED, not sent, when the provider is not set up", async () => {
    live();
    delete process.env.AGENTMAIL_API_KEY;
    findUnique.mockResolvedValue(row());
    const r = await sendOutreachEmail("e1");
    expect(r.error).toMatch(/Email is not set up/);
    expect(update.mock.calls[0][0].data).toMatchObject({ status: "FAILED", sentAt: null });
  });

  it("records FAILED without sentAt when sending fails", async () => {
    live();
    send.mockRejectedValue(new Error("nope"));
    findUnique.mockResolvedValue(row());
    const r = await sendOutreachEmail("e1");
    expect(r).toEqual({ status: "FAILED", skipped: false, error: "AgentMail: nope" });
    expect(update.mock.calls[0][0].data.sentAt).toBeNull();
  });

  it("uses the same idempotency key for a retry, and a new one when the content changes", async () => {
    live();
    send.mockResolvedValue({ messageId: "m9", threadId: "t1" });
    for (const bodyHtml of ["<p>b</p>", "<p>b</p>", "<p>edited</p>"]) {
      findUnique.mockResolvedValue(row({ bodyHtml }));
      await sendOutreachEmail("e1");
    }
    const [first, retry, edited] = send.mock.calls.map((c) => c[2].headers["Idempotency-Key"]);
    expect(first).toMatch(/^[A-Za-z0-9\-._~]{1,256}$/);
    expect(retry).toBe(first);
    expect(edited).not.toBe(first);
  });
});
