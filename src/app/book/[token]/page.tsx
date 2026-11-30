import { prisma } from "@/lib/prisma";
import { parseSlots } from "@/lib/serializers";
import { SlotPicker } from "./slot-picker";

export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4 py-10">
      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">{children}</div>
    </main>
  );
}

function Message({ title, body }: { title: string; body: string }) {
  return (
    <Shell>
      <h1 className="text-xl font-semibold text-slate-900">{title}</h1>
      <p className="mt-2 text-sm text-slate-600">{body}</p>
    </Shell>
  );
}

export default async function BookPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!UUID_RE.test(token)) return <Message title="Link not found" body="This booking link is not valid." />;

  const interview = await prisma.interview.findUnique({
    where: { bookingToken: token },
    include: { application: { include: { job: true, candidate: true } } },
  });
  if (!interview) return <Message title="Link not found" body="This booking link is not valid." />;

  const { job, candidate } = interview.application;
  const settings = await prisma.recruiterSettings.findUnique({ where: { recruiterId: job.recruiterId } });
  const timezone = settings?.timezone ?? "Asia/Kolkata";

  if (interview.status === "EXPIRED" || interview.status === "CANCELLED") {
    return (
      <Message
        title="This link has expired"
        body="The invitation window has closed. Please reply to the recruiter's email if you are still interested."
      />
    );
  }

  const first = candidate.name.split(" ")[0] || candidate.name;
  const booked =
    interview.status === "BOOKED" && interview.startsAt && interview.endsAt
      ? { start: interview.startsAt.toISOString(), end: interview.endsAt.toISOString() }
      : null;

  return (
    <Shell>
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Interview</p>
      <h1 className="mt-1 text-xl font-semibold text-slate-900">{job.title}</h1>
      <p className="mt-1 text-sm text-slate-600">
        {booked ? `Hi ${first}, you are all set.` : `Hi ${first}, pick a time that works for you.`}
      </p>
      <SlotPicker
        token={token}
        slots={parseSlots(interview.offeredSlots)}
        booked={booked}
        fallbackTimezone={timezone}
        meetUrl={interview.meetUrl}
      />
    </Shell>
  );
}
