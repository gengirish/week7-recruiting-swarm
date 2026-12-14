import { BillingPanel } from "@/components/BillingPanel";

export default function BillingPage() {
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold text-slate-900">Billing</h1>
      <BillingPanel />
    </div>
  );
}
