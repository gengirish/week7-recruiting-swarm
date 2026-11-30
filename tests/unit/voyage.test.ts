import { afterEach, describe, expect, it } from "vitest";
import { EMBEDDING_DIM, embed } from "@/lib/voyage";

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
