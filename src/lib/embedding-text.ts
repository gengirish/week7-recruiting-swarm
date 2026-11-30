import type { CandidateProfile } from "@/lib/types";

export function profileToEmbeddingText(p: CandidateProfile): string {
  const parts: string[] = [];
  if (p.summary) parts.push(p.summary);
  if (p.skills.length) parts.push(`Skills: ${p.skills.join(", ")}`);
  if (p.yearsExperience != null) parts.push(`${p.yearsExperience} years of experience`);
  for (const e of p.experience) {
    parts.push([e.title, e.company].filter(Boolean).join(" at "));
    if (e.highlights.length) parts.push(e.highlights.join(". "));
  }
  for (const ed of p.education) {
    parts.push([ed.degree, ed.field, ed.institution].filter(Boolean).join(" "));
  }
  return parts.join("\n");
}

export function jobToEmbeddingText(j: {
  title: string;
  description: string;
  requiredSkills: string[];
  minYears: number;
}): string {
  const parts = [j.title, j.description];
  if (j.requiredSkills.length) parts.push(`Skills: ${j.requiredSkills.join(", ")}`);
  if (j.minYears > 0) parts.push(`${j.minYears}+ years of experience`);
  return parts.join("\n");
}
