import type { Stage } from "@prisma/client";
import type { Metrics, StageCounts } from "@/lib/dto";
import { prisma } from "@/lib/prisma";

export function median(nums: number[]): number | null {
  if (nums.length === 0) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** num/den in 0..1, or null when the denominator is 0. */
export function rate(num: number, den: number): number | null {
  return den > 0 ? num / den : null;
}

const INVITED_OR_LATER: Stage[] = ["INVITED", "SCHEDULED", "ATTENDED", "NO_SHOW", "EXPIRED"];
const SCHEDULED_OR_LATER: Stage[] = ["SCHEDULED", "ATTENDED", "NO_SHOW"];

export type MetricRow = { stage: Stage; createdAt: Date; invitedAt: Date | null; scheduledAt?: Date | null };

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Pure metrics computation over application rows. */
export function computeMetrics(rows: MetricRow[]): Metrics {
  const stageCounts: StageCounts = {};
  for (const r of rows) stageCounts[r.stage] = (stageCounts[r.stage] ?? 0) + 1;

  const hours = rows
    .filter((r) => r.invitedAt)
    .map((r) => (r.invitedAt!.getTime() - r.createdAt.getTime()) / 3_600_000)
    .filter((h) => h >= 0);
  const med = median(hours);

  const invited = rows.filter((r) => r.invitedAt != null || INVITED_OR_LATER.includes(r.stage)).length;
  const booked = rows.filter((r) => r.scheduledAt != null || SCHEDULED_OR_LATER.includes(r.stage)).length;
  const attended = stageCounts.ATTENDED ?? 0;
  const noShow = stageCounts.NO_SHOW ?? 0;

  return {
    stageCounts,
    total: rows.length,
    medianUploadToInviteHours: med == null ? null : round2(med),
    bookingRate: rate(booked, invited),
    showUpRate: rate(attended, attended + noShow),
    attended,
    noShow,
  };
}

export async function getMetrics(recruiterId: string, jobId?: string): Promise<Metrics> {
  const rows = await prisma.application.findMany({
    where: { job: { recruiterId }, ...(jobId ? { jobId } : {}) },
    select: { stage: true, createdAt: true, invitedAt: true, scheduledAt: true },
  });
  return computeMetrics(rows);
}
