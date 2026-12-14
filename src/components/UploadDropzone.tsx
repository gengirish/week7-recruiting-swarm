"use client";
import { useRef, useState } from "react";
import { Loader2, Upload } from "lucide-react";
import { ApiError, sendForm } from "./fetcher";
import { QuotaNotice } from "./QuotaNotice";
import { cn } from "@/lib/utils";

export function UploadDropzone({ jobId, onUploaded }: { jobId: string; onUploaded: () => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quota, setQuota] = useState<{ message: string; details: unknown } | null>(null);

  async function upload(files: FileList | File[]) {
    const list = Array.from(files).filter((f) => f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf"));
    if (!list.length) {
      setError("Only PDF files are accepted.");
      return;
    }
    setBusy(true);
    setError(null);
    setQuota(null);
    try {
      const form = new FormData();
      for (const f of list) form.append("files", f);
      await sendForm(`/api/jobs/${jobId}/resumes`, form);
      onUploaded();
    } catch (e) {
      if (e instanceof ApiError && e.code === "QUOTA_EXCEEDED") {
        setQuota({ message: e.message, details: e.details });
        return;
      }
      setError(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  return (
    <div>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          void upload(e.dataTransfer.files);
        }}
        className={cn(
          "flex items-center gap-3 rounded-lg border border-dashed px-4 py-2.5 text-sm",
          drag ? "border-blue-600 bg-blue-50" : "border-slate-300 bg-white",
        )}
      >
        {busy ? (
          <Loader2 size={16} className="animate-spin text-blue-600" />
        ) : (
          <Upload size={16} className="text-slate-500" />
        )}
        <span className="text-slate-600">{busy ? "Uploading…" : "Drop resume PDFs here or"}</span>
        <button
          type="button"
          disabled={busy}
          onClick={() => inputRef.current?.click()}
          className="rounded-md bg-blue-600 px-3 py-1 font-medium text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50"
        >
          Choose files
        </button>
        <input
          ref={inputRef}
          data-testid="upload-input"
          type="file"
          accept="application/pdf"
          multiple
          className="sr-only"
          aria-label="Upload resume PDFs"
          onChange={(e) => e.target.files && void upload(e.target.files)}
        />
      </div>
      {quota && <QuotaNotice message={quota.message} details={quota.details} />}
      {error && (
        <p role="alert" className="mt-1 text-sm text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}
