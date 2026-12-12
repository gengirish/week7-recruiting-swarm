import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { send, setApiKey, findUnique, update } = vi.hoisted(() => ({
  send: vi.fn(),
  setApiKey: vi.fn(),
  findUnique: vi.fn(),
  update: vi.fn(),
}));
vi.mock("@sendgrid/mail", () => ({ default: { send, setApiKey } }));

vi.mock("@/lib/prisma", () => ({ prisma: { outreachEmail: { findUnique, update } } }));

import { sendEmail, sendOutreachEmail } from "@/lib/sendgrid";

const ENV_KEYS = ["FIXTURE_MODE", "SENDGRID_API_KEY", "SENDGRID_FROM"];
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
  process.env.SENDGRID_API_KEY = "SG.test";
  process.env.SENDGRID_FROM = "recruiting@example.com";
}

describe("sendEmail", () => {
  it.each(["SENDGRID_API_KEY", "SENDGRID_FROM"])("returns FAILED with the reason when %s is missing", async (key) => {
    live();
    delete process.env[key];
    const r = await sendEmail({ to: "a@b.c", subject: "Hi", html: "<p>x</p>" });
    expect(r.status).toBe("FAILED");
    expect(r.error).toMatch(/Email is not set up/);
    expect(send).not.toHaveBeenCalled();
    expect(setApiKey).not.toHaveBeenCalled();
  });

  it("returns LOGGED in fixture mode even with keys set", async () => {
    live();
    process.env.FIXTURE_MODE = "1";
    expect((await sendEmail({ to: "a@b.c", subject: "Hi", html: "x" })).status).toBe("LOGGED");
    expect(send).not.toHaveBeenCalled();
  });

  it("sends via SendGrid and extracts the message id", async () => {
    live();
    send.mockResolvedValue([{ headers: { "x-message-id": "msg123" } }, {}]);
    const r = await sendEmail({ to: "a@b.c", subject: "Hi", html: "<p>x</p>", customArgs: { emailId: "e1" } });
    expect(r).toEqual({ status: "SENT", messageId: "msg123" });
    expect(setApiKey).toHaveBeenCalledWith("SG.test");
    expect(send).toHaveBeenCalledWith({
      to: "a@b.c",
      from: "recruiting@example.com",
      subject: "Hi",
      html: "<p>x</p>",
      customArgs: { emailId: "e1" },
    });
  });

  it("never throws: returns FAILED with the error", async () => {
    live();
    send.mockRejectedValue(new Error("403 Forbidden"));
    const r = await sendEmail({ to: "a@b.c", subject: "Hi", html: "x" });
    expect(r.status).toBe("FAILED");
    expect(r.messageId).toBeNull();
    expect(r.error).toContain("403");
  });

  it("includes SendGrid's own explanation in the error", async () => {
    live();
    const body = { errors: [{ message: "The from address does not match a verified Sender Identity" }] };
    send.mockRejectedValue(Object.assign(new Error("Forbidden"), { response: { body } }));
    const r = await sendEmail({ to: "a@b.c", subject: "Hi", html: "x" });
    expect(r.error).toBe("Forbidden: The from address does not match a verified Sender Identity");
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

  it("sends with emailId customArg and records SENT + message id + sentAt", async () => {
    live();
    send.mockResolvedValue([{ headers: { "x-message-id": "m9" } }, {}]);
    findUnique.mockResolvedValue(row());
    const r = await sendOutreachEmail("e1");
    expect(r).toEqual({ status: "SENT", skipped: false });
    expect(send.mock.calls[0][0].customArgs).toEqual({ emailId: "e1" });
    const data = update.mock.calls[0][0].data;
    expect(data.status).toBe("SENT");
    expect(data.sendgridMessageId).toBe("m9");
    expect(data.sentAt).toBeInstanceOf(Date);
  });

  it("records FAILED, not sent, when SendGrid is not set up", async () => {
    live();
    delete process.env.SENDGRID_API_KEY;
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
    expect(r).toEqual({ status: "FAILED", skipped: false, error: "nope" });
    expect(update.mock.calls[0][0].data.sentAt).toBeNull();
  });
});
