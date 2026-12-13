import { normalizeSkill } from "@/lib/extract";
import type { ScoreBreakdown, SkillEvidence } from "@/lib/types";

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const round1 = (n: number) => Math.round(n * 10) / 10;

/** One-way: having the key also satisfies each listed skill, never the other way round. */
const IMPLIES: Record<string, string[]> = {
  pyspark: ["Spark", "Python"],
};

/** Normalised required skills in order, blanks dropped, and entries that normalise to the same thing counted once. */
function requiredList(requiredSkills: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const req of requiredSkills) {
    const n = normalizeSkill(req);
    if (!n || seen.has(n.toLowerCase())) continue;
    seen.add(n.toLowerCase());
    out.push(n);
  }
  return out;
}

/** Splits the required skills into those the candidate has and those they lack. Both lists keep the required order. */
export function matchSkills(
  candidateSkills: string[],
  requiredSkills: string[],
): { matched: string[]; missing: string[] } {
  const have = new Set<string>();
  for (const s of candidateSkills) {
    const n = normalizeSkill(s).toLowerCase();
    if (!n) continue;
    have.add(n);
    for (const implied of IMPLIES[n] ?? []) have.add(implied.toLowerCase());
  }
  const matched: string[] = [];
  const missing: string[] = [];
  for (const n of requiredList(requiredSkills)) (have.has(n.toLowerCase()) ? matched : missing).push(n);
  return { matched, missing };
}

/**
 * Embedding cosines for resume-vs-JD text typically sit in 0.2..0.9, so a raw
 * cosine would never look like a 0..100 score. We rescale: (cosine - 0.2) / 0.7, clamped to 0..1.
 * Evidence only counts for skills still missing after name matching; evidence for anything else is ignored.
 */
export function computeScore(i: {
  cosine: number;
  candidateSkills: string[];
  requiredSkills: string[];
  yearsExperience: number | null;
  minYears: number;
  skillEvidence?: SkillEvidence[];
  embeddingModel?: string | null;
}): ScoreBreakdown {
  const semanticScore = clamp((i.cosine - 0.2) / 0.7, 0, 1) * 100;

  const byName = matchSkills(i.candidateSkills, i.requiredSkills);
  const stillMissing = new Map(byName.missing.map((s) => [s.toLowerCase(), s]));
  const applied = new Map<string, SkillEvidence>();
  for (const e of i.skillEvidence ?? []) {
    const key = normalizeSkill(e.skill).toLowerCase();
    const skill = stillMissing.get(key);
    if (!skill || applied.has(key) || !e.evidence.trim()) continue;
    applied.set(key, { skill, evidence: e.evidence });
  }
  const matchedSkills = requiredList(i.requiredSkills).filter(
    (s) => !stillMissing.has(s.toLowerCase()) || applied.has(s.toLowerCase()),
  );
  const missingSkills = byName.missing.filter((s) => !applied.has(s.toLowerCase()));
  const total = matchedSkills.length + missingSkills.length;
  const skillCoverage = total === 0 ? 100 : (matchedSkills.length / total) * 100;

  return {
    cosine: i.cosine,
    semanticScore: round1(semanticScore),
    skillCoverage: round1(skillCoverage),
    matchedSkills,
    missingSkills,
    skillEvidence: [...applied.values()],
    meetsMinYears: i.minYears <= 0 ? true : (i.yearsExperience ?? 0) >= i.minYears,
    fitScore: round1(0.7 * semanticScore + 0.3 * skillCoverage),
    embeddingModel: i.embeddingModel ?? null,
  };
}
