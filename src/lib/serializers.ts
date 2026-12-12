/** Prisma rows -> dto.ts shapes. */
import { Prisma } from "@prisma/client";
import type { Job } from "@prisma/client";
import type { ApplicationDTO, InterviewDTO, JobDetail, JobSummary, StageCounts } from "@/lib/dto";
import { resumeHref } from "@/lib/blob";
import { appUrl } from "@/lib/env";
import { ScoreBreakdownSchema, SlotSchema, type CandidateProfile } from "@/lib/types";
import { prisma } from "@/lib/prisma";
import { hasEmbedding } from "@/lib/vector";
import { z } from "zod";

export const applicationInclude = {
  candidate: { omit: { parseTrace: true } }, // large; served on demand by /api/applications/[id]/trace
  emails: { orderBy: { createdAt: "asc" } },
  interview: true,
} satisfies Prisma.ApplicationInclude;

export type ApplicationRow = Prisma.ApplicationGetPayload<{ include: typeof applicationInclude }>;

const SlotsSchema = z.array(SlotSchema);

export function parseSlots(json: unknown) {
  const r = SlotsSchema.safeParse(json);
  return r.success ? r.data : [];
}

function serializeInterview(i: NonNullable<ApplicationRow["interview"]>): InterviewDTO {
  return {
    id: i.id,
    status: i.status,
    offeredSlots: parseSlots(i.offeredSlots),
    startsAt: i.startsAt?.toISOString() ?? null,
    endsAt: i.endsAt?.toISOString() ?? null,
    meetUrl: i.meetUrl,
    bookingUrl: `${appUrl()}/book/${i.bookingToken}`,
  };
}

export function serializeApplication(a: ApplicationRow): ApplicationDTO {
  const breakdown = ScoreBreakdownSchema.safeParse(a.skillMatch);
  const c = a.candidate;
  return {
    id: a.id,
    stage: a.stage,
    fitScore: a.fitScore,
    scoreBreakdown: breakdown.success ? breakdown.data : null,
    rejectionReason: a.rejectionReason,
    failureReason: a.failureReason,
    workflowRunId: a.workflowRunId,
    createdAt: a.createdAt.toISOString(),
    updatedAt: a.updatedAt.toISOString(),
    candidate: {
      id: c.id,
      name: c.name,
      email: c.email,
      phone: c.phone,
      location: c.location,
      skills: c.skills,
      yearsExperience: c.yearsExperience,
      summary: c.summary,
      // Json columns hold CandidateProfile["education"/"experience"] written by the parse step.
      education: (Array.isArray(c.education) ? c.education : []) as CandidateProfile["education"],
      experience: (Array.isArray(c.experience) ? c.experience : []) as CandidateProfile["experience"],
      resumeUrl: resumeHref(c.id),
    },
    emails: a.emails.map((e) => ({
      id: e.id,
      kind: e.kind,
      subject: e.subject,
      bodyHtml: e.bodyHtml,
      draftedBy: e.draftedBy,
      status: e.status,
      sentAt: e.sentAt?.toISOString() ?? null,
    })),
    interview: a.interview ? serializeInterview(a.interview) : null,
  };
}

export async function loadApplicationDTO(id: string): Promise<ApplicationDTO | null> {
  const row = await prisma.application.findUnique({ where: { id }, include: applicationInclude });
  return row ? serializeApplication(row) : null;
}

/** fitScore desc, nulls last. */
export function sortApplications(apps: ApplicationDTO[]): ApplicationDTO[] {
  return [...apps].sort((a, b) => {
    if (a.fitScore == null && b.fitScore == null) return 0;
    if (a.fitScore == null) return 1;
    if (b.fitScore == null) return -1;
    return b.fitScore - a.fitScore;
  });
}

export async function serializeJobDetail(job: Job): Promise<JobDetail> {
  const rows = await prisma.application.findMany({ where: { jobId: job.id }, include: applicationInclude });
  return {
    id: job.id,
    title: job.title,
    description: job.description,
    requiredSkills: job.requiredSkills,
    minYears: job.minYears,
    status: job.status,
    createdAt: job.createdAt.toISOString(),
    applications: sortApplications(rows.map(serializeApplication)),
  };
}

export async function listJobSummaries(recruiterId: string): Promise<JobSummary[]> {
  const jobs = await prisma.job.findMany({ where: { recruiterId }, orderBy: { createdAt: "desc" } });
  if (jobs.length === 0) return [];
  const groups = await prisma.application.groupBy({
    by: ["jobId", "stage"],
    where: { jobId: { in: jobs.map((j) => j.id) } },
    _count: { _all: true },
  });
  const flags = await Promise.all(
    jobs.map((j) => hasEmbedding("Job", j.id).catch(() => false)),
  );
  return jobs.map((j, idx) => {
    const stageCounts: StageCounts = {};
    let total = 0;
    for (const g of groups) {
      if (g.jobId !== j.id) continue;
      stageCounts[g.stage] = g._count._all;
      total += g._count._all;
    }
    return {
      id: j.id,
      title: j.title,
      status: j.status,
      requiredSkills: j.requiredSkills,
      minYears: j.minYears,
      createdAt: j.createdAt.toISOString(),
      hasEmbedding: flags[idx],
      stageCounts,
      total,
    };
  });
}
