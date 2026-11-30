"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { send } from "./fetcher";
import { TagInput } from "./TagInput";

const input =
  "mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-blue-600";

export function NewJobForm() {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [skills, setSkills] = useState<string[]>([]);
  const [minYears, setMinYears] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { id } = await send<{ id: string }>("/api/jobs", "POST", {
        title: title.trim(),
        description: description.trim(),
        requiredSkills: skills,
        minYears,
      });
      router.push(`/dashboard/jobs/${id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create job");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="max-w-2xl space-y-4 rounded-lg border border-slate-200 bg-white p-5">
      <div>
        <label htmlFor="job-title" className="text-sm font-medium text-slate-800">
          Title
        </label>
        <input id="job-title" required value={title} onChange={(e) => setTitle(e.target.value)} className={input} />
      </div>
      <div>
        <label htmlFor="job-desc" className="text-sm font-medium text-slate-800">
          Job description
        </label>
        <textarea
          id="job-desc"
          required
          rows={10}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          className={input}
        />
      </div>
      <div>
        <label htmlFor="job-skills" className="text-sm font-medium text-slate-800">
          Required skills
        </label>
        <div className="mt-1">
          <TagInput id="job-skills" value={skills} onChange={setSkills} />
        </div>
      </div>
      <div>
        <label htmlFor="job-years" className="text-sm font-medium text-slate-800">
          Minimum years of experience
        </label>
        <input
          id="job-years"
          type="number"
          min={0}
          max={50}
          value={minYears}
          onChange={(e) => setMinYears(Math.max(0, Number(e.target.value) || 0))}
          className={`${input} w-28`}
        />
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={busy || !title.trim() || !description.trim()}
        className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50"
      >
        {busy ? "Saving…" : "Create job"}
      </button>
    </form>
  );
}
