import Link from "next/link";

export default function Home() {
  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-6 px-6 py-24">
      <h1 className="text-4xl font-semibold tracking-tight">Recruiting Swarm</h1>
      <p className="text-lg text-slate-600">
        Resume → structured profile → fit score → personalised outreach → booked interview. Every email
        waits for a recruiter&apos;s approval.
      </p>
      <Link href="/dashboard" className="w-fit rounded-lg bg-slate-900 px-5 py-3 font-medium text-white hover:bg-slate-700">
        Open recruiter dashboard
      </Link>
    </main>
  );
}
