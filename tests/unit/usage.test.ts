import { readFileSync } from "node:fs";
import path from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const year = new Date().getUTCFullYear();
const month = new Date().getUTCMonth();
const period = {
  id: "p1",
  periodStart: new Date(Date.UTC(year, month, 1)),
  periodEnd: new Date(Date.UTC(year, month + 1, 1)),
  usedTokens: 0,
  reservedTokens: 0,
};

const m = vi.hoisted(() => {
  const eventCreateMany = vi.fn();
  const tx = {
    usageEvent: { createMany: eventCreateMany },
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
  };
  return {
    eventCreateMany,
    tx,
    subscriptionFindMany: vi.fn(),
    periodCreateMany: vi.fn(),
    periodFind: vi.fn(),
    periodUpdate: vi.fn(),
    transaction: vi.fn(),
  };
});
vi.mock("@/lib/prisma", () => ({
  prisma: {
    subscription: { findMany: m.subscriptionFindMany },
    usagePeriod: { createMany: m.periodCreateMany, findUniqueOrThrow: m.periodFind, update: m.periodUpdate },
    $transaction: m.transaction,
  },
}));

import { __setAnthropicForTests } from "@/lib/anthropic";
import { extractProfile } from "@/lib/extract";
import { draftOutreach } from "@/lib/outreach";
import { computeScore } from "@/lib/scoring";
import { judgeSkills } from "@/lib/skill-judge";
import type { CandidateProfile } from "@/lib/types";
import { FIXTURE_USAGE, anthropicTokens, quotaExceeded, recordUsage } from "@/lib/usage";
import { embed } from "@/lib/voyage";
import type { QuotaDTO } from "@/lib/dto";

const load = (n: string) => JSON.parse(readFileSync(path.join(process.cwd(), "tests/fixtures/claude", n), "utf8"));
const ctx = { recruiterId: "r1", applicationId: "a1" };
const profile: CandidateProfile = {
  name: "Asha Verma",
  email: null,
  phone: null,
  location: null,
  summary: "Engineer",
  skills: ["TypeScript"],
  yearsExperience: 6,
  education: [],
  experience: [{ company: "Acme", title: "Engineer", startDate: null, endDate: null, highlights: ["Built things"] }],
};

/** What recordUsage wrote, one entry per UsageEvent insert. */
const events = () => m.eventCreateMany.mock.calls.map((c) => c[0].data[0]);

let savedFixture: string | undefined;
let savedVoyage: string | undefined;
beforeEach(() => {
  savedFixture = process.env.FIXTURE_MODE;
  savedVoyage = process.env.VOYAGE_API_KEY;
  delete process.env.FIXTURE_MODE;
  delete process.env.VOYAGE_API_KEY;
  vi.clearAllMocks();
  m.subscriptionFindMany.mockResolvedValue([]);
  m.periodCreateMany.mockResolvedValue({ count: 1 });
  m.periodFind.mockResolvedValue(period);
  m.eventCreateMany.mockResolvedValue({ count: 1 });
  m.tx.$queryRaw.mockResolvedValue([{ reservedTokens: 20_000, usagePeriodId: "p1" }]);
  m.tx.$executeRaw.mockResolvedValue(1);
  m.transaction.mockImplementation(async (cb: (tx: typeof m.tx) => unknown) => cb(m.tx));
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  __setAnthropicForTests(undefined);
  if (savedFixture === undefined) delete process.env.FIXTURE_MODE;
  else process.env.FIXTURE_MODE = savedFixture;
  if (savedVoyage === undefined) delete process.env.VOYAGE_API_KEY;
  else process.env.VOYAGE_API_KEY = savedVoyage;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("anthropicTokens", () => {
  it("adds cache reads and writes to the input side", () => {
    expect(
      anthropicTokens({ input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3, cache_creation_input_tokens: 2 }),
    ).toEqual({ inputTokens: 15, outputTokens: 5 });
  });
  it("tolerates a missing usage object and null cache fields", () => {
    expect(anthropicTokens(undefined)).toEqual({ inputTokens: 0, outputTokens: 0 });
    expect(anthropicTokens({ input_tokens: 4, output_tokens: 1, cache_read_input_tokens: null })).toEqual({
      inputTokens: 4,
      outputTokens: 1,
    });
  });
});

describe("recordUsage", () => {
  it("never throws, even when the database does", async () => {
    m.transaction.mockRejectedValue(new Error("db down"));
    await expect(
      recordUsage(ctx, { operation: "PARSE", model: "x", inputTokens: 1, outputTokens: 1, requestId: "q" }),
    ).resolves.toBeUndefined();
  });

  it("does nothing more after a duplicate requestId", async () => {
    m.eventCreateMany.mockResolvedValue({ count: 0 });
    await recordUsage(ctx, { operation: "PARSE", model: "x", inputTokens: 1, outputTokens: 1, requestId: "q" });
    expect(m.tx.$executeRaw).not.toHaveBeenCalled();
  });
});

const quota = (over: Partial<QuotaDTO>): QuotaDTO => ({
  tier: "FREE",
  limit: 100_000,
  used: 80_000,
  reserved: 0,
  remaining: 20_000,
  periodStart: "2027-01-01T00:00:00.000Z",
  periodEnd: "2027-02-01T00:00:00.000Z",
  ...over,
});

describe("quotaExceeded", () => {
  const now = new Date("2026-12-13T00:00:00Z");

  it("returns 402 with details and a Free upgrade hint when some resumes still fit", async () => {
    const res = quotaExceeded(quota({ periodEnd: "2027-01-01T00:00:00.000Z" }), 60_000, "upload", now);
    expect(res.status).toBe(402);
    const body = await res.json();
    expect(body.code).toBe("QUOTA_EXCEEDED");
    expect(body.error).toBe(
      "This upload needs about 60,000 tokens and your Free plan has 20,000 left until 1 Jan. Upload fewer resumes or upgrade to Pro.",
    );
    expect(body.details).toMatchObject({ needed: 60_000, resumesAllowed: 1, quota: { remaining: 20_000 } });
  });

  it("suggests waiting or upgrading when not even one resume fits on Free", async () => {
    const body = await quotaExceeded(quota({ remaining: 5_000 }), 20_000, "upload", now).json();
    expect(body.error).toContain("has 5,000 left until 1 Feb");
    expect(body.error).toContain("Upgrade to Pro, or try again after 1 Feb");
    expect(body.details.resumesAllowed).toBe(0);
  });

  it("never suggests upgrading on Pro, and says when the quota resets", async () => {
    const some = await quotaExceeded(quota({ tier: "PRO", remaining: 20_000 }), 60_000, "upload", now).json();
    expect(some.error).toContain("your Pro plan");
    expect(some.error).not.toMatch(/upgrade/i);
    expect(some.error).toContain("Upload fewer resumes.");
    const none = await quotaExceeded(quota({ tier: "PRO", remaining: 0 }), 20_000, "upload", now).json();
    expect(none.error).not.toMatch(/upgrade/i);
    expect(none.error).toContain("when your quota resets");
  });

  it("words a retry as a retry", async () => {
    const body = await quotaExceeded(quota({ remaining: 0 }), 20_000, "retry", now).json();
    expect(body.error.startsWith("This retry needs about 20,000 tokens")).toBe(true);
  });

  it("ties the reset to the renewal when the paid cycle has already ended", async () => {
    const q = quota({ tier: "PRO", remaining: 0, periodEnd: "2026-12-12T00:00:00.000Z" });
    const body = await quotaExceeded(q, 20_000, "upload", now).json();
    expect(body.error).not.toContain("12 Dec");
    expect(body.error).toContain("once your renewal payment goes through");
  });
});

describe("AI libraries record usage at every response", () => {
  it("extractProfile records each attempt, including the one that fails validation", async () => {
    const create = vi
      .fn()
      .mockResolvedValueOnce({ ...load("profile-malformed.json"), id: "msg_1", model: "m", usage: { input_tokens: 100, output_tokens: 10 } })
      .mockResolvedValueOnce({
        ...load("profile-good-2.json"),
        id: "msg_2",
        model: "m",
        usage: { input_tokens: 200, output_tokens: 20, cache_read_input_tokens: 50 },
      });
    __setAnthropicForTests({ messages: { create } } as unknown as Anthropic);
    await extractProfile(new Uint8Array([1]), { usage: ctx });
    expect(events()).toMatchObject([
      { operation: "PARSE", providerRequestId: "msg_1", inputTokens: 100, outputTokens: 10, applicationId: "a1" },
      { operation: "PARSE", providerRequestId: "msg_2", inputTokens: 250, outputTokens: 20 },
    ]);
  });

  it("extractProfile copes with a response that has no id or usage", async () => {
    const bare = { ...load("profile-good-1.json"), id: undefined, usage: undefined };
    __setAnthropicForTests({ messages: { create: vi.fn().mockResolvedValue(bare) } } as unknown as Anthropic);
    await extractProfile(new Uint8Array([1]), { usage: ctx });
    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({ inputTokens: 0, outputTokens: 0 });
    expect(events()[0].providerRequestId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("extractProfile records nothing without a usage context", async () => {
    __setAnthropicForTests({ messages: { create: vi.fn().mockResolvedValue(load("profile-good-1.json")) } } as unknown as Anthropic);
    await extractProfile(new Uint8Array([1]));
    expect(m.transaction).not.toHaveBeenCalled();
  });

  it("judgeSkills records a reply it then rejects", async () => {
    const create = vi.fn().mockResolvedValue({
      id: "msg_j",
      model: "m",
      usage: { input_tokens: 30, output_tokens: 4 },
      content: [{ type: "tool_use", id: "t", name: "record_skill_evidence", input: { nope: true } }],
    });
    __setAnthropicForTests({ messages: { create } } as unknown as Anthropic);
    expect(await judgeSkills({ profile, missingSkills: ["Go"], usage: ctx })).toEqual([]);
    expect(events()).toMatchObject([{ operation: "SKILL_JUDGE", providerRequestId: "msg_j", inputTokens: 30, outputTokens: 4 }]);
  });

  it("draftOutreach records the response", async () => {
    const create = vi.fn().mockResolvedValue({
      id: "msg_d",
      model: "m",
      usage: { input_tokens: 70, output_tokens: 40 },
      content: [{ type: "tool_use", id: "t", name: "write_outreach", input: { subject: "S", body: "Hi" } }],
    });
    __setAnthropicForTests({ messages: { create } } as unknown as Anthropic);
    const score = computeScore({ cosine: 0.5, candidateSkills: [], requiredSkills: [], yearsExperience: 1, minYears: 0 });
    const d = await draftOutreach({ profile, job: { title: "T", description: "d" }, score, usage: ctx });
    expect(d.source).toBe("claude");
    expect(events()).toMatchObject([{ operation: "DRAFT", providerRequestId: "msg_d", inputTokens: 70, outputTokens: 40 }]);
  });

  it("embed records Voyage's total_tokens per batch under its own request id", async () => {
    process.env.VOYAGE_API_KEY = "k";
    let n = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init: RequestInit) => {
        const input = JSON.parse(init.body as string).input as string[];
        const withUsage = n++ === 0;
        return new Response(
          JSON.stringify({
            data: input.map((_, index) => ({ embedding: [0], index })),
            ...(withUsage ? { usage: { total_tokens: 321 } } : {}),
          }),
        );
      }),
    );
    await embed(Array.from({ length: 130 }, (_, i) => `t${i}`), "document", { recruiterId: "r1" });
    const ev = events();
    expect(ev).toHaveLength(2);
    expect(ev[0]).toMatchObject({ operation: "EMBED", model: "voyage-3.5", inputTokens: 321, outputTokens: 0, applicationId: null });
    expect(ev[1]).toMatchObject({ inputTokens: 0 }); // a response without usage falls back to 0
    expect(ev[0].providerRequestId).not.toBe(ev[1].providerRequestId);
  });

  it("records nothing when the key is missing and fixture mode is off", async () => {
    __setAnthropicForTests(null);
    await extractProfile(new Uint8Array([1]), { usage: ctx });
    await judgeSkills({ profile, missingSkills: ["Go"], usage: ctx });
    await embed(["x"], "document", ctx);
    expect(m.transaction).not.toHaveBeenCalled();
  });
});

describe("fixture mode records canned counts", () => {
  beforeEach(() => {
    process.env.FIXTURE_MODE = "1";
    process.env.VOYAGE_API_KEY = "k"; // fixture mode wins over a key
  });

  it("charges PARSE, SKILL_JUDGE, DRAFT and EMBED the fixed numbers under model 'fixture'", async () => {
    await extractProfile(new Uint8Array([1]), { usage: ctx });
    await judgeSkills({ profile, missingSkills: ["Go"], usage: ctx });
    const score = computeScore({ cosine: 0.5, candidateSkills: [], requiredSkills: [], yearsExperience: 1, minYears: 0 });
    const d = await draftOutreach({ profile, job: { title: "T", description: "d" }, score, usage: ctx });
    expect(d.source).toBe("template");
    await embed(["a", "b"], "document", ctx);
    expect(events().map((e) => [e.operation, e.model, e.inputTokens, e.outputTokens])).toEqual([
      ["PARSE", "fixture", 7500, 2200],
      ["SKILL_JUDGE", "fixture", 2000, 1500],
      ["DRAFT", "fixture", 2000, 1000],
      ["EMBED", "fixture", 500, 0],
    ]);
    expect(FIXTURE_USAGE.PARSE).toEqual({ inputTokens: 7500, outputTokens: 2200 });
    expect(new Set(events().map((e) => e.providerRequestId)).size).toBe(4);
  });

  it("skips the skill judge charge when no skills are missing", async () => {
    await judgeSkills({ profile, missingSkills: [], usage: ctx });
    expect(m.transaction).not.toHaveBeenCalled();
  });
});
