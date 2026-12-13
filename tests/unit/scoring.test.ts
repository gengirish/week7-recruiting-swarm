import { describe, expect, it } from "vitest";
import { computeScore, matchSkills } from "@/lib/scoring";

const round = (n: number) => Math.round(n * 10) / 10;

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

  it("counts the four known name mismatches as matches", () => {
    const pairs: [string, string][] = [
      ["Spark", "Apache Spark"],
      ["Apache Airflow", "Airflow"],
      ["React 18", "React"],
      ["PySpark", "Apache Spark"],
    ];
    for (const [have, need] of pairs) {
      const r = matchSkills([have], [need]);
      expect(r.missing, `${have} vs ${need}`).toEqual([]);
      expect(r.matched).toHaveLength(1);
    }
  });

  it("does not match different numbered standards", () => {
    expect(matchSkills(["ISO 27001"], ["ISO 9001"]).missing).toEqual(["Iso 9001"]);
    expect(matchSkills(["SOC 2"], ["SOC 1"]).matched).toEqual([]);
  });

  it("treats PySpark as one-way", () => {
    expect(matchSkills(["PySpark"], ["Spark", "Python"]).matched).toEqual(["Spark", "Python"]);
    expect(matchSkills(["Spark", "Python"], ["PySpark"])).toEqual({ matched: [], missing: ["PySpark"] });
  });

  it("counts a required skill once and skips blanks", () => {
    const r = matchSkills(["Spark", " "], ["Spark", "Apache Spark", "", "Go"]);
    expect(r).toEqual({ matched: ["Spark"], missing: ["Go"] });
  });

  it("applies evidence to missing skills only, keeping required order", () => {
    const r = computeScore({
      ...base,
      cosine: 0.9,
      candidateSkills: ["Go"],
      requiredSkills: ["Kafka", "Go", "dbt", "Redis"],
      skillEvidence: [
        { skill: "DBT", evidence: "built dbt-like models" },
        { skill: "Go", evidence: "ignored, already matched" },
        { skill: "Rust", evidence: "ignored, not required" },
        { skill: "dbt", evidence: "second entry for the same skill" },
        { skill: "Kafka", evidence: "ran event streaming" },
      ],
      embeddingModel: "voyage-3",
    });
    expect(r.matchedSkills).toEqual(["Kafka", "Go", "dbt"]);
    expect(r.missingSkills).toEqual(["Redis"]);
    expect(r.skillEvidence).toEqual([
      { skill: "dbt", evidence: "built dbt-like models" },
      { skill: "Kafka", evidence: "ran event streaming" },
    ]);
    expect(r.skillCoverage).toBe(75);
    expect(r.fitScore).toBe(round(0.7 * 100 + 0.3 * 75));
    expect(r.embeddingModel).toBe("voyage-3");
  });

  it("defaults skillEvidence and embeddingModel", () => {
    const r = computeScore({ ...base, cosine: 0.5, requiredSkills: ["Go"] });
    expect(r.skillEvidence).toEqual([]);
    expect(r.embeddingModel).toBeNull();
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
