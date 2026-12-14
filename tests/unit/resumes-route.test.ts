import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  job: vi.fn(),
  candidateCreate: vi.fn(),
  appUpsert: vi.fn(),
  appUpdate: vi.fn(),
  storeResume: vi.fn(),
  start: vi.fn(),
  reserveTokens: vi.fn(),
  releaseApp: vi.fn(),
  releasePeriod: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    job: { findUnique: m.job },
    candidate: { create: m.candidateCreate },
    application: { upsert: m.appUpsert, update: m.appUpdate },
  },
}));
vi.mock("@/lib/auth", () => ({ getRecruiterId: async () => "r1" }));
vi.mock("@/lib/blob", () => ({ storeResume: m.storeResume }));
vi.mock("workflow/api", () => ({ start: m.start }));
vi.mock("@/workflows/candidate-pipeline", () => ({ candidatePipeline: {} }));
vi.mock("@/lib/usage", async (orig) => ({
  ...(await orig<typeof import("@/lib/usage")>()),
  reserveTokens: m.reserveTokens,
  releaseApplicationReservation: m.releaseApp,
  releasePeriodReservation: m.releasePeriod,
}));

import { POST } from "@/app/api/jobs/[id]/resumes/route";

const pdf = (name: string) => new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 1, 2])], name, { type: "application/pdf" });
const req = (files: File[]) => {
  const form = new FormData();
  for (const f of files) form.append("files", f);
  return new Request("http://localhost/api/jobs/j1/resumes", { method: "POST", body: form });
};
const call = (files: File[]) => POST(req(files), { params: Promise.resolve({ id: "j1" }) });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  m.job.mockResolvedValue({ id: "j1", recruiterId: "r1" });
  m.reserveTokens.mockResolvedValue({ ok: true, periodId: "p1" });
  m.storeResume.mockResolvedValue({ url: "blob://x" });
  m.candidateCreate.mockResolvedValue({ id: "c1" });
  let n = 0;
  m.appUpsert.mockImplementation(async () => ({ id: `a${++n}` }));
  m.start.mockResolvedValue({ runId: "run1" });
  m.appUpdate.mockResolvedValue({});
});

describe("POST /api/jobs/[id]/resumes quota", () => {
  it("returns 402 and stores and creates nothing when the batch does not fit", async () => {
    m.reserveTokens.mockResolvedValue({
      ok: false,
      quota: {
        tier: "FREE",
        limit: 100_000,
        used: 80_000,
        reserved: 0,
        remaining: 20_000,
        periodStart: "2027-01-01T00:00:00.000Z",
        periodEnd: "2027-02-01T00:00:00.000Z",
      },
    });
    const res = await call([pdf("a.pdf"), pdf("b.pdf"), pdf("c.pdf")]);
    expect(res.status).toBe(402);
    const body = await res.json();
    expect(body.code).toBe("QUOTA_EXCEEDED");
    expect(body.details).toMatchObject({ needed: 60_000, resumesAllowed: 1 });
    expect(m.reserveTokens).toHaveBeenCalledWith("r1", 60_000);
    expect(m.storeResume).not.toHaveBeenCalled();
    expect(m.candidateCreate).not.toHaveBeenCalled();
    expect(m.appUpsert).not.toHaveBeenCalled();
    expect(m.start).not.toHaveBeenCalled();
  });

  it("does not reserve for a file that fails validation", async () => {
    const bad = new File([new Uint8Array([1, 2, 3])], "x.pdf", { type: "application/pdf" });
    const res = await call([pdf("a.pdf"), bad]);
    expect(res.status).toBe(400);
    expect(m.reserveTokens).not.toHaveBeenCalled();
  });

  it("gives each created application its share and the period", async () => {
    const res = await call([pdf("a.pdf"), pdf("b.pdf")]);
    expect(res.status).toBe(201);
    expect(m.reserveTokens).toHaveBeenCalledWith("r1", 40_000);
    for (const [arg] of m.appUpsert.mock.calls) {
      expect(arg.create).toMatchObject({ reservedTokens: 20_000, usagePeriodId: "p1" });
    }
    expect(m.releasePeriod).not.toHaveBeenCalled();
  });

  it("releases the application's reservation when start() fails", async () => {
    m.start.mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce({ runId: "run2" });
    const res = await call([pdf("a.pdf"), pdf("b.pdf")]);
    expect(res.status).toBe(201);
    expect(m.releaseApp).toHaveBeenCalledTimes(1);
    expect(m.releaseApp).toHaveBeenCalledWith("a1");
    expect(m.appUpdate).toHaveBeenCalledWith({
      where: { id: "a1" },
      data: { stage: "FAILED", failureReason: "Could not start the workflow run" },
    });
  });

  it("releases the part not yet assigned when storage throws midway, then rethrows", async () => {
    m.storeResume.mockResolvedValueOnce({ url: "blob://1" }).mockRejectedValueOnce(new Error("blob down"));
    const res = await call([pdf("a.pdf"), pdf("b.pdf"), pdf("c.pdf")]);
    expect(res.status).toBe(500); // withErrors turns the rethrow into INTERNAL
    expect(m.releasePeriod).toHaveBeenCalledWith("p1", 40_000); // file 1 was assigned; files 2 and 3 were not
  });
});
