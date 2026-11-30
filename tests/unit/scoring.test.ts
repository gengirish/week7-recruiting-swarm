import { describe, expect, it } from "vitest";
import { computeScore } from "@/lib/scoring";

const base = { candidateSkills: [], requiredSkills: [], yearsExperience: 5, minYears: 3 };

describe("computeScore", () => {
  it("blends 70/30 and rounds to 1dp", () => {
    // cosine 0.55 -> semantic 50; coverage 1/2 -> 50
    const r = computeScore({ ...base, cosine: 0.55, candidateSkills: ["JS"], requiredSkills: ["JavaScript", "Go"] });
    expect(r.semanticScore).toBe(50);
    expect(r.skillCoverage).toBe(50);
    expect(r.fitScore).toBe(50);
    const r2 = computeScore({ ...base, cosine: 0.9, candidateSkills: [], requiredSkills: ["Go"] });
    expect(r2.fitScore).toBe(70);
  });

  it("clamps cosine edges", () => {
    expect(computeScore({ ...base, cosine: 0.1 }).semanticScore).toBe(0);
    expect(computeScore({ ...base, cosine: 0.2 }).semanticScore).toBe(0);
    expect(computeScore({ ...base, cosine: 0.9 }).semanticScore).toBe(100);
    expect(computeScore({ ...base, cosine: 1 }).semanticScore).toBe(100);
    expect(computeScore({ ...base, cosine: -1 }).semanticScore).toBe(0);
  });

  it("normalises aliases on both sides", () => {
    const r = computeScore({
      ...base,
      cosine: 0.5,
      candidateSkills: ["JS", "k8s"],
      requiredSkills: ["JavaScript", "Kubernetes", "postgres"],
    });
    expect(r.matchedSkills).toEqual(["JavaScript", "Kubernetes"]);
    expect(r.missingSkills).toEqual(["PostgreSQL"]);
    expect(r.skillCoverage).toBeCloseTo(66.7, 1);
  });

  it("gives 100 coverage with no required skills", () => {
    const r = computeScore({ ...base, cosine: 0.2 });
    expect(r.skillCoverage).toBe(100);
    expect(r.fitScore).toBe(30);
    expect(r.matchedSkills).toEqual([]);
    expect(r.missingSkills).toEqual([]);
  });

  it("computes meetsMinYears", () => {
    expect(computeScore({ ...base, cosine: 0.5, yearsExperience: 3, minYears: 3 }).meetsMinYears).toBe(true);
    expect(computeScore({ ...base, cosine: 0.5, yearsExperience: 2.9, minYears: 3 }).meetsMinYears).toBe(false);
    expect(computeScore({ ...base, cosine: 0.5, yearsExperience: null, minYears: 3 }).meetsMinYears).toBe(false);
    expect(computeScore({ ...base, cosine: 0.5, yearsExperience: null, minYears: 0 }).meetsMinYears).toBe(true);
  });
});
