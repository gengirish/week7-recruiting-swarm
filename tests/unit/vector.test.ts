import { beforeEach, describe, expect, it, vi } from "vitest";

const { queryRaw, executeRaw } = vi.hoisted(() => ({ queryRaw: vi.fn(), executeRaw: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { $queryRaw: queryRaw, $executeRaw: executeRaw } }));

import { cosineFit, embeddingModelOf, setEmbedding, toVectorLiteral } from "@/lib/vector";

describe("toVectorLiteral", () => {
  it("formats a 1024-dim vector", () => {
    const v = new Array(1024).fill(0.5);
    const s = toVectorLiteral(v);
    expect(s.startsWith("[0.5,0.5")).toBe(true);
    expect(s.endsWith("]")).toBe(true);
    expect(s.split(",")).toHaveLength(1024);
  });
  it("rejects wrong length", () => {
    expect(() => toVectorLiteral([1, 2, 3])).toThrow(/1024/);
  });
  it("rejects non-finite values", () => {
    const v = new Array(1024).fill(0);
    v[5] = NaN;
    expect(() => toVectorLiteral(v)).toThrow(/finite/);
    v[5] = Infinity;
    expect(() => toVectorLiteral(v)).toThrow(/finite/);
  });
});

beforeEach(() => {
  queryRaw.mockReset();
  executeRaw.mockReset();
});

/** A tagged-template mock call is (strings, ...values); join the SQL text for assertions. */
const sqlOf = (call: unknown[]) => (call[0] as string[]).join("?");

describe("setEmbedding", () => {
  it("writes vector and model in one UPDATE, model as a bound parameter", async () => {
    await setEmbedding("Job", "job_1", new Array(1024).fill(0.5), "voyage-3.5");
    expect(executeRaw).toHaveBeenCalledTimes(1);
    const call = executeRaw.mock.calls[0];
    expect(sqlOf(call)).toContain(`"embeddingModel" =`);
    expect(sqlOf(call)).not.toContain("voyage-3.5");
    expect(call.slice(1)).toContain("voyage-3.5");
    expect(call.slice(1)).toContain("job_1");
  });
});

describe("cosineFit", () => {
  it("maps a row to cosine and model", async () => {
    queryRaw.mockResolvedValue([{ cosine: "0.75", model: "offline-hash-v1" }]);
    expect(await cosineFit("app_1")).toEqual({ cosine: 0.75, model: "offline-hash-v1" });
  });
  it("returns null when no row matches", async () => {
    queryRaw.mockResolvedValue([]);
    expect(await cosineFit("app_1")).toBeNull();
  });
  it("requires both models to be non-null and equal in SQL", async () => {
    queryRaw.mockResolvedValue([]);
    await cosineFit("app_1");
    const sql = sqlOf(queryRaw.mock.calls[0]);
    expect(sql).toContain(`c."embeddingModel" = j."embeddingModel"`);
    expect(sql).toContain(`c."embeddingModel" IS NOT NULL`);
  });
});

describe("embeddingModelOf", () => {
  it("returns the stored model", async () => {
    queryRaw.mockResolvedValue([{ model: "voyage-3.5" }]);
    expect(await embeddingModelOf("Candidate", "c1")).toBe("voyage-3.5");
  });
  it("returns null when the row or embedding is missing", async () => {
    queryRaw.mockResolvedValue([]);
    expect(await embeddingModelOf("Candidate", "c1")).toBeNull();
    expect(sqlOf(queryRaw.mock.calls[0])).toContain(`"embedding" IS NOT NULL`);
  });
  it("returns null when the model is unknown", async () => {
    queryRaw.mockResolvedValue([{ model: null }]);
    expect(await embeddingModelOf("Job", "j1")).toBeNull();
  });
});
