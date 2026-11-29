import { JobBoard } from "@/components/JobBoard";

export default async function JobPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <JobBoard jobId={id} />;
}
