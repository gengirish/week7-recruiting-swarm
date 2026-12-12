/**
 * JSON shapes returned by the API routes and consumed by the dashboard.
 * Dates are ISO strings. All responses are wrapped in ApiResponse<T> (src/lib/api-response.ts).
 */
import type { EmailKind, EmailStatus, InterviewStatus, JobStatus, Stage } from "@prisma/client";
import type { ParseTrace } from "@/lib/parse-trace";
import type { CandidateProfile, ScoreBreakdown, Slot } from "@/lib/types";

export type StageCounts = Partial<Record<Stage, number>>;

/** GET /api/jobs → JobSummary[] */
export type JobSummary = {
  id: string;
  title: string;
  status: JobStatus;
  requiredSkills: string[];
  minYears: number;
  createdAt: string;
  hasEmbedding: boolean;
  stageCounts: StageCounts;
  total: number;
};

export type OutreachEmailDTO = {
  id: string;
  kind: EmailKind;
  subject: string;
  bodyHtml: string;
  draftedBy: string; // "claude" | "template" | "recruiter-edited" | "system"
  status: EmailStatus;
  sentAt: string | null;
};

export type InterviewDTO = {
  id: string;
  status: InterviewStatus;
  offeredSlots: Slot[];
  startsAt: string | null;
  endsAt: string | null;
  meetUrl: string | null;
  bookingUrl: string; // APP_URL/book/<token>
};

/** One Kanban card + everything the candidate drawer needs. */
export type ApplicationDTO = {
  id: string;
  stage: Stage;
  fitScore: number | null;
  scoreBreakdown: ScoreBreakdown | null;
  rejectionReason: string | null;
  failureReason: string | null;
  workflowRunId: string | null;
  createdAt: string;
  updatedAt: string;
  candidate: {
    id: string;
    name: string;
    email: string | null;
    phone: string | null;
    location: string | null;
    skills: string[];
    yearsExperience: number | null;
    summary: string | null;
    education: CandidateProfile["education"];
    experience: CandidateProfile["experience"];
    resumeUrl: string; // browser-openable URL (Blob URL or /api/resumes/<file>)
  };
  emails: OutreachEmailDTO[];
  interview: InterviewDTO | null;
};

/** GET /api/applications/[id]/trace. Null when nothing is recorded: not parsed yet, or parsed before traces existed. */
export type ParseTraceDTO = { trace: ParseTrace | null };

/** GET /api/jobs/[id] */
export type JobDetail = {
  id: string;
  title: string;
  description: string;
  requiredSkills: string[];
  minYears: number;
  status: JobStatus;
  createdAt: string;
  applications: ApplicationDTO[]; // sorted by fitScore desc, nulls last
};

/** GET /api/metrics?jobId=<optional> */
export type Metrics = {
  stageCounts: StageCounts;
  total: number;
  medianUploadToInviteHours: number | null;
  bookingRate: number | null; // SCHEDULED-or-later / INVITED-or-later, 0..1
  showUpRate: number | null; // ATTENDED / (ATTENDED + NO_SHOW), 0..1
  attended: number;
  noShow: number;
};

/** GET/PUT /api/settings */
export type SettingsDTO = {
  timezone: string;
  workdayStartHour: number;
  workdayEndHour: number;
  interviewMinutes: number;
  calendar: {
    connected: boolean;
    hasCalendarScope: boolean;
    scopes: string[];
    mode: "google" | "fixture" | "unconfigured";
    /** Why the calendar is not connected, when known. */
    problem?: string;
  };
};
