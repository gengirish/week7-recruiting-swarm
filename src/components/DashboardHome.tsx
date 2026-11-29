"use client";
import Link from "next/link";
import useSWR from "swr";
import { Plus } from "lucide-react";
import type { JobSummary, Metrics } from "@/lib/dto";
import { KANBAN_COLUMNS } from "@/lib/stages";
import { fetcher } from "./fetcher";
import { MetricCard } from "./MetricCard";

const pct = (v: number | null | undefined) => (v == null ? "-" : `${Math.round(v * 100)}%`);

export function DashboardHome() {
  const jobs = useSWR<JobSummary[]>("/api/jobs", fetcher);
  const metrics = useSWR<Metrics>("/api/metrics", fetcher);
  const m = metrics.data;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold text-slate-900">Jobs</h1>
        <Link
          href="/dashboard/jobs/new"
          className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
        >
          <Plus size={14} /> Create job
        </Link>
      </div>

      <section aria-label="Metrics" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <MetricCard label="Candidates" value={m ? String(m.total) : "-"} hint="across all jobs" />
        <MetricCard
          label="Median upload to invite"
          value={m?.medianUploadToInviteHours == null ? "-" : `${m.medianUploadToInviteHours.toFixed(1)} h`}
        />
        <MetricCard label="Booking rate" value={pct(m?.bookingRate)} hint="scheduled / invited" />
        <MetricCard
          label="Show-up rate"
          value={pct(m?.showUpRate)}
          hint={m ? `${m.attended} attended, ${m.noShow} no-show` : undefined}
        />
      </section>

      {m && (
        <section aria-label="Pipeline counts">
          <h2 className="mb-2 text-sm font-semibold text-slate-700">Pipeline</h2>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {KANBAN_COLUMNS.map((col) => {
              const n = col.stages.reduce((sum, s) => sum + (m.stageCounts[s] ?? 0), 0);
              return <MetricCard key={col.key} label={col.title} value={String(n)} />;
            })}
          </div>
        </section>
      )}
      {metrics.error && (
        <p role="alert" className="text-sm text-red-700">
          Metrics unavailable: {metrics.error instanceof Error ? metrics.error.message : "error"}
        </p>
      )}

      <section aria-label="Job list">
        {jobs.isLoading && <p className="text-sm text-slate-500">Loading…</p>}
        {jobs.error && (
          <p role="alert" className="text-sm text-red-700">
            {jobs.error instanceof Error ? jobs.error.message : "Failed to load jobs"}
          </p>
        )}
        {jobs.data && jobs.data.length === 0 && (
          <div className="rounded-lg border border-dashed border-slate-300 bg-white p-10 text-center">
            <p className="text-sm text-slate-600">No jobs yet. Create one to start screening resumes.</p>
            <Link
              href="/dashboard/jobs/new"
              className="mt-3 inline-flex items-center gap-1 rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700"
            >
              <Plus size={14} /> Create job
            </Link>
          </div>
        )}
        {jobs.data && jobs.data.length > 0 && (
          <ul className="divide-y divide-slate-200 overflow-hidden rounded-lg border border-slate-200 bg-white">
            {jobs.data.map((j) => (
              <li key={j.id}>
                <Link
                  href={`/dashboard/jobs/${j.id}`}
                  className="flex items-center justify-between gap-4 px-4 py-3 hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-600"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-slate-900">{j.title}</p>
                    <p className="truncate text-xs text-slate-500">
                      {j.requiredSkills.join(", ") || "No required skills"} · min {j.minYears} yrs ·{" "}
                      {new Date(j.createdAt).toLocaleDateString()}
                    </p>
                  </div>
                  <span className="shrink-0 text-sm tabular-nums text-slate-700">{j.total} candidates</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
