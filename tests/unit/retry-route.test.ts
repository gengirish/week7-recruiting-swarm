import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  appFind: vi.fn(),
  updateMany: vi.fn(),
  appUpdate: vi.fn(),
  start: vi.fn(),
  reserveTokens: vi.fn(),
  releaseApp: vi.fn(),
  releasePeriod: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    application: { findUnique: m.appFind, updateMany: m.updateMany, update: m.appUpdate },
    interview: { deleteMany: vi.fn() },
    outreachEmail: { deleteMany: vi.fn() },
  },
}));
vi.mock("@/lib/auth", () => ({ getRecruiterId: async () => "r1" }));
vi.mock("workflow/api", () => ({ start: m.start }));
vi.mock("@/workflows/candidate-pipeline", () => ({ candidatePipeline: {} }));
vi.mock("@/lib/serializers", () => ({ loadApplicationDTO: async () => ({ id: "a1" }) }));
vi.mock("@/lib/usage", async (orig) => ({
  ...(await orig<typeof import("@/lib/usage")>()),
  reserveTokens: m.reserveTokens,
  releaseApplicationReservation: m.releaseApp,
  releasePeriodReservation: m.releasePeriod,
}));

import { POST } from "@/app/api/applications/[id]/retry/route";

const call = () => POST(new Request("http://localhost/x", { method: "POST" }), { params: Promise.resolve({ id: "a1" }) });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  m.appFind.mockResolvedValue({ id: "a1", stage: "FAILED", reservedTokens: 0, usagePeriodId: null, job: { recruiterId: "r1" } });
  m.reserveTokens.mockResolvedValue({ ok: true, periodId: "p2" });
  m.updateMany.mockResolvedValue({ count: 1 });
  m.start.mockResolvedValue({ runId: "run" });
  m.appUpdate.mockResolvedValue({});
});

describe("POST /api/applications/[id]/retry quota", () => {
  it("returns 402 and changes nothing when there is no room", async () => {
    m.reserveTokens.mockResolvedValue({
      ok: false,
      quota: { tier: "PRO", limit: 1, used: 1, reserved: 0, remaining: 0, periodStart: "2027-01-01T00:00:00.000Z", periodEnd: "2027-02-01T00:00:00.000Z" },
    });
    const res = await call();
    expect(res.status).toBe(402);
    expect(m.updateMany).not.toHaveBeenCalled();
    expect(m.start).not.toHaveBeenCalled();
  });

  it("assigns the reservation in the same write as the reset", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(m.updateMany.mock.calls[0][0].data).toMatchObject({ stage: "UPLOADED", reservedTokens: 20_000, usagePeriodId: "p2" });
  });

  it("gives the reservation back when the reset loses the race", async () => {
    m.updateMany.mockResolvedValue({ count: 0 });
    const res = await call();
    expect(res.status).toBe(409);
    expect(m.releasePeriod).toHaveBeenCalledWith("p2", 20_000);
    expect(m.start).not.toHaveBeenCalled();
  });

  it("releases the application's reservation when start() fails", async () => {
    m.start.mockRejectedValue(new Error("boom"));
    const res = await call();
    expect(res.status).toBe(500);
    expect(m.releaseApp).toHaveBeenCalledWith("a1");
  });

  it("returns a leftover reservation on the old period once the reset wins", async () => {
    m.appFind.mockResolvedValue({ id: "a1", stage: "FAILED", reservedTokens: 7_000, usagePeriodId: "p1", job: { recruiterId: "r1" } });
    await call();
    expect(m.updateMany.mock.calls[0][0].where).toMatchObject({ reservedTokens: 7_000, usagePeriodId: "p1" });
    expect(m.releasePeriod).toHaveBeenCalledWith("p1", 7_000);
  });
});
