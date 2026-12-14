import { z } from "zod";

/** Structured profile Claude extracts from a resume PDF. Shared by extract.ts, the workflow and the UI. */
export const EducationSchema = z.object({
  institution: z.string(),
  degree: z.string().nullable(),
  field: z.string().nullable(),
  startYear: z.number().int().nullable(),
  endYear: z.number().int().nullable(),
});

export const ExperienceSchema = z.object({
  company: z.string(),
  title: z.string(),
  startDate: z.string().nullable().describe("YYYY-MM or YYYY"),
  endDate: z.string().nullable().describe("YYYY-MM, YYYY, or null if current"),
  highlights: z.array(z.string()).describe("Up to 4 concrete achievements, verbatim facts only"),
});

export const CandidateProfileSchema = z.object({
  name: z.string().min(1),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  location: z.string().nullable(),
  summary: z.string().describe("2-3 sentence neutral summary of the candidate"),
  skills: z.array(z.string()).describe("Normalised canonical skill names, e.g. 'JavaScript' not 'JS'"),
  yearsExperience: z.number().nullable().describe("Total professional years, estimated from dates"),
  education: z.array(EducationSchema),
  experience: z.array(ExperienceSchema),
});
export type CandidateProfile = z.infer<typeof CandidateProfileSchema>;

/** A required skill Claude matched because the profile shows it under another name, with the quote that shows it. */
export const SkillEvidenceSchema = z.object({ skill: z.string(), evidence: z.string() });
export type SkillEvidence = z.infer<typeof SkillEvidenceSchema>;

/** Stored in Application.skillMatch so the dashboard can explain the score. */
export const ScoreBreakdownSchema = z.object({
  cosine: z.number().describe("raw cosine similarity, -1..1"),
  semanticScore: z.number().describe("cosine rescaled to 0..100"),
  skillCoverage: z.number().describe("0..100, share of required skills matched"),
  matchedSkills: z.array(z.string()),
  missingSkills: z.array(z.string()),
  skillEvidence: z.array(SkillEvidenceSchema).default([]).describe("the subset of matchedSkills that Claude matched"),
  meetsMinYears: z.boolean(),
  fitScore: z.number().describe("0.7*semanticScore + 0.3*skillCoverage, rounded to 1dp"),
  embeddingModel: z.string().nullable().default(null).describe("model behind the cosine; null on scores older than this field"),
});
export type ScoreBreakdown = z.infer<typeof ScoreBreakdownSchema>;

/** An interview slot. ISO-8601 strings so it survives workflow serialisation. */
export const SlotSchema = z.object({ start: z.string(), end: z.string() });
export type Slot = z.infer<typeof SlotSchema>;

export type BusyInterval = { start: string; end: string };

export type WorkingHours = {
  timezone: string; // IANA, e.g. "Asia/Kolkata"
  startHour: number; // 0-23 local
  endHour: number; // 1-24 local
};

export type DraftEmail = { subject: string; bodyHtml: string };

/** Who wrote an outreach draft: Claude, or the built-in template used when Claude is unavailable or fails. */
export type DraftSource = "claude" | "template";

/** Payload the dashboard sends to resume the approval hook. */
export const ApprovalDecisionSchema = z.discriminatedUnion("approve", [
  z.object({ approve: z.literal(true), editedSubject: z.string().optional(), editedBody: z.string().optional() }),
  z.object({ approve: z.literal(false), reason: z.string().min(1) }),
]);
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;

/** Payload the /book page sends to resume the booking hook. */
export const BookingChoiceSchema = z.object({ slot: SlotSchema });
export type BookingChoice = z.infer<typeof BookingChoiceSchema>;

/** Delivery event from the email provider, already verified and translated (see agentmail.ts). */
export type EmailEvent = { type: "delivered" | "opened" | "failed"; messageId: string };
