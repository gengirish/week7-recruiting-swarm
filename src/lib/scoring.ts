import { normalizeSkill } from "@/lib/extract";
import type { ScoreBreakdown } from "@/lib/types";

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Embedding cosines for resume-vs-JD text typically sit in 0.2..0.9, so a raw
 * cosine would never look like a 0..100 score. We rescale: (cosine - 0.2) / 0.7, clamped to 0..1.
 */
export function computeScore(i: {
  cosine: number;
  candidateSkills: string[];
  requiredSkills: string[];
  yearsExperience: number | null;
  minYears: number;
}): ScoreBreakdown {
  const semanticScore = clamp((i.cosine - 0.2) / 0.7, 0, 1) * 100;

  const have = new Set(i.candidateSkills.map((s) => normalizeSkill(s).toLowerCase()));
  const matchedSkills: string[] = [];
  const missingSkills: string[] = [];
  for (const req of i.requiredSkills) {
    const n = normalizeSkill(req);
    if (!n) continue;
    (have.has(n.toLowerCase()) ? matchedSkills : missingSkills).push(n);
  }
  const total = matchedSkills.length + missingSkills.length;
  const skillCoverage = total === 0 ? 100 : (matchedSkills.length / total) * 100;

  return {
    cosine: i.cosine,
    semanticScore: round1(semanticScore),
    skillCoverage: round1(skillCoverage),
    matchedSkills,
    missingSkills,
    meetsMinYears: i.minYears <= 0 ? true : (i.yearsExperience ?? 0) >= i.minYears,
    fitScore: round1(0.7 * semanticScore + 0.3 * skillCoverage),
  };
}
