"use client";
import { useCallback, useRef, useState } from "react";
import Link from "next/link";
import useSWR from "swr";
import type { Stage } from "@prisma/client";
import { ArrowLeft } from "lucide-react";
import type { ApplicationDTO, JobDetail } from "@/lib/dto";
import type { ApprovalDecision } from "@/lib/types";
import { ACTIVE_STAGES } from "@/lib/stages";
import { CandidateDrawer } from "./CandidateDrawer";
import { ApiError, fetcher, send } from "./fetcher";
import { QuotaNotice } from "./QuotaNotice";
import { Kanban } from "./Kanban";
import { UploadDropzone } from "./UploadDropzone";

/** The API answers before the workflow moves the card, so one refetch can still read the old stage. */
const SETTLE_MS = 30_000;

export function JobBoard({ jobId }: { jobId: string }) {
  const key = `/api/jobs/${jobId}`;
  const settleUntil = useRef(0);
  const { data, error, isLoading, mutate } = useSWR<JobDetail>(key, fetcher, {
    refreshInterval: (d) => {
      if (Date.now() < settleUntil.current) return 2000;
      return d?.applications.some((a) => ACTIVE_STAGES.includes(a.stage)) ? 5000 : 0;
    },
  });
  const [openId, setOpenId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [quotaBlock, setQuotaBlock] = useState<{ message: string; details: unknown } | null>(null);
  const closeDrawer = useCallback(() => setOpenId(null), []);

  /** Run a POST, optimistically moving an application to `nextStage`; rolls back and rethrows on error. */
  async function act(appId: string, path: string, body: unknown, nextStage: Stage) {
    setActionError(null);
    setQuotaBlock(null);
    const patch = (j: JobDetail): JobDetail => ({
      ...j,
      applications: j.applications.map((a) => (a.id === appId ? { ...a, stage: nextStage } : a)),
    });
    try {
      await mutate(
        async (current) => {
          await send(`/api/applications/${appId}/${path}`, "POST", body);
          settleUntil.current = Date.now() + SETTLE_MS;
          return current;
        },
        { optimisticData: (current) => (current ? patch(current) : (current as unknown as JobDetail)), rollbackOnError: true, revalidate: true },
      );
    } catch (e) {
      if (e instanceof ApiError && e.code === "QUOTA_EXCEEDED") {
        setQuotaBlock({ message: e.message, details: e.details });
      } else {
        setActionError(e instanceof Error ? e.message : "Action failed");
      }
      throw e;
    }
  }

  const apps: ApplicationDTO[] = data?.applications ?? [];
  const open = apps.find((a) => a.id === openId) ?? null;

  return (
    <div>
      <Link
        href="/dashboard"
        className="inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600"
      >
        <ArrowLeft size={14} /> All jobs
      </Link>
      <div className="mt-2 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold text-slate-900">{data?.title ?? "Job"}</h1>
          {data && data.requiredSkills.length > 0 && (
            <p className="mt-1 text-sm text-slate-600">
              {data.requiredSkills.join(", ")} · min {data.minYears} yrs
            </p>
          )}
        </div>
        <UploadDropzone jobId={jobId} onUploaded={() => void mutate()} />
      </div>

      {quotaBlock && <QuotaNotice message={quotaBlock.message} details={quotaBlock.details} />}
      {(error || actionError) && (
        <p role="alert" className="mt-3 rounded-md bg-red-50 p-2 text-sm text-red-800">
          {actionError ?? (error instanceof Error ? error.message : "Failed to load job")}
        </p>
      )}
      {isLoading && <p className="mt-6 text-sm text-slate-500">Loading…</p>}
      {data && apps.length === 0 && (
        <p className="mt-6 rounded-lg border border-dashed border-slate-300 bg-white p-6 text-center text-sm text-slate-600">
          No candidates yet. Upload resume PDFs to start the pipeline.
        </p>
      )}

      <div className="mt-5">
        <Kanban
          applications={apps}
          onOpen={setOpenId}
          onRetry={(id) => act(id, "retry", undefined, "UPLOADED").catch(() => undefined)}
        />
      </div>

      {open && (
        <CandidateDrawer
          app={open}
          onClose={closeDrawer}
          onDecide={(d: ApprovalDecision) => act(open.id, "decision", d, d.approve ? "APPROVED" : "REJECTED")}
          onAttendance={(attended) =>
            act(open.id, "attendance", { attended }, attended ? "ATTENDED" : "NO_SHOW")
          }
        />
      )}
    </div>
  );
}
