import { NewJobForm } from "@/components/NewJobForm";

export default function NewJobPage() {
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold text-slate-900">Create job</h1>
      <NewJobForm />
    </div>
  );
}
