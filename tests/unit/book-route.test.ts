import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { findUnique, isSlotStillFree, resumeHook } = vi.hoisted(() => ({
  findUnique: vi.fn(),
  isSlotStillFree: vi.fn(),
  resumeHook: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: { interview: { findUnique } } }));
vi.mock("@/lib/calendar", () => ({ isSlotStillFree }));
vi.mock("workflow/api", () => ({ resumeHook }));

import { POST } from "@/app/api/book/[token]/route";

const TOKEN = "3f2b8c1e-1111-4222-8333-444455556666";
const slot = { start: "2026-11-30T05:00:00.000Z", end: "2026-11-30T05:30:00.000Z" };
const book = async () => {
  const req = new Request(`http://localhost/api/book/${TOKEN}`, { method: "POST", body: JSON.stringify({ slot }) });
  const res = await POST(req, { params: Promise.resolve({ token: TOKEN }) });
  return { status: res.status, body: await res.json() };
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  findUnique.mockResolvedValue({ id: "iv1", status: "OFFERED", offeredSlots: [slot], application: { job: { recruiterId: "u1" } } });
});
afterEach(() => vi.restoreAllMocks());

describe("POST /api/book/[token]", () => {
  it("resumes the workflow when the slot is free", async () => {
    isSlotStillFree.mockResolvedValue(true);
    expect((await book()).status).toBe(200);
    expect(resumeHook).toHaveBeenCalledWith(`booking:${TOKEN}`, { slot });
  });

  it("rejects a slot that is busy now", async () => {
    isSlotStillFree.mockResolvedValue(false);
    expect(await book()).toMatchObject({ status: 409, body: { code: "SLOT_TAKEN" } });
    expect(resumeHook).not.toHaveBeenCalled();
  });

  it("does not confirm the booking when the calendar cannot be read", async () => {
    isSlotStillFree.mockRejectedValue(new Error("google down"));
    expect(await book()).toMatchObject({ status: 503, body: { code: "CALENDAR_UNAVAILABLE" } });
    expect(resumeHook).not.toHaveBeenCalled();
  });
});
