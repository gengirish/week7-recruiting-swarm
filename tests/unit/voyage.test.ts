import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EMBEDDING_DIM,
  OFFLINE_EMBEDDING_MODEL,
  VOYAGE_MODEL,
  currentEmbeddingModel,
  embed,
} from "@/lib/voyage";

const dot = (a: number[], b: number[]) => a.reduce((s, v, i) => s + v * b[i], 0);

describe("voyage fallback embedding", () => {
  const prev = process.env.VOYAGE_API_KEY;
  afterEach(() => {
    if (prev === undefined) delete process.env.VOYAGE_API_KEY;
    else process.env.VOYAGE_API_KEY = prev;
  });

  it("is 1024-dim, L2-normalised and deterministic", async () => {
    delete process.env.VOYAGE_API_KEY;
    const [a, a2] = await embed(
      ["Senior TypeScript engineer with React", "Senior TypeScript engineer with React"],
      "document",
    );
    expect(a).toHaveLength(EMBEDDING_DIM);
    expect(Math.sqrt(dot(a, a))).toBeCloseTo(1, 6);
    expect(a).toEqual(a2);
  });

  it("scores similar texts higher than dissimilar", async () => {
    delete process.env.VOYAGE_API_KEY;
    const [job, similar, other] = await embed(
      [
        "Frontend engineer React TypeScript Next.js web applications",
        "Frontend developer experienced in React, TypeScript and Next.js",
        "Registered nurse providing patient care in hospital wards",
      ],
      "query",
    );
    expect(dot(job, similar)).toBeGreaterThan(dot(job, other));
  });

  it("returns [] for no input and handles empty text", async () => {
    delete process.env.VOYAGE_API_KEY;
    expect(await embed([], "document")).toEqual([]);
    const [v] = await embed([""], "document");
    expect(v).toHaveLength(EMBEDDING_DIM);
  });
});

describe("embedding model tag", () => {
  const prevKey = process.env.VOYAGE_API_KEY;
  const prevFixture = process.env.FIXTURE_MODE;
  afterEach(() => {
    if (prevKey === undefined) delete process.env.VOYAGE_API_KEY;
    else process.env.VOYAGE_API_KEY = prevKey;
    if (prevFixture === undefined) delete process.env.FIXTURE_MODE;
    else process.env.FIXTURE_MODE = prevFixture;
    vi.unstubAllGlobals();
  });

  it("is the offline model without a key", () => {
    delete process.env.FIXTURE_MODE;
    delete process.env.VOYAGE_API_KEY;
    expect(currentEmbeddingModel()).toBe(OFFLINE_EMBEDDING_MODEL);
  });

  it("is the Voyage model with a key", () => {
    delete process.env.FIXTURE_MODE;
    process.env.VOYAGE_API_KEY = "test-key";
    expect(currentEmbeddingModel()).toBe(VOYAGE_MODEL);
  });

  it("is the offline model in fixture mode even with a key", () => {
    process.env.FIXTURE_MODE = "1";
    process.env.VOYAGE_API_KEY = "test-key";
    expect(currentEmbeddingModel()).toBe(OFFLINE_EMBEDDING_MODEL);
  });

  it("sends VOYAGE_MODEL in the request body", async () => {
    delete process.env.FIXTURE_MODE;
    process.env.VOYAGE_API_KEY = "test-key";
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ data: [{ embedding: new Array(EMBEDDING_DIM).fill(0.1), index: 0 }] })),
    );
    vi.stubGlobal("fetch", fetchMock);
    const [v] = await embed(["hello"], "document");
    expect(v).toHaveLength(EMBEDDING_DIM);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(JSON.parse(init.body as string).model).toBe(VOYAGE_MODEL);
  });
});
