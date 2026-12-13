import Link from "next/link";
import { UserButton } from "@clerk/nextjs";
import { BillingBanner } from "@/components/BillingBanner";

const bypass = process.env.NEXT_PUBLIC_E2E_BYPASS === "1" || !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

const linkClass =
  "rounded-md px-2.5 py-1 text-sm font-medium text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-600";

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen">
      <header className="border-b border-slate-200 bg-white">
        <nav aria-label="Main" className="mx-auto flex h-12 max-w-7xl items-center justify-between px-4">
          <div className="flex items-center gap-4">
            <Link href="/dashboard" className="text-sm font-semibold text-slate-900">
              Recruiting Swarm
            </Link>
            <Link href="/dashboard" className={linkClass}>
              Jobs
            </Link>
            <Link href="/dashboard/settings" className={linkClass}>
              Settings
            </Link>
            <Link href="/dashboard/billing" className={linkClass}>
              Billing
            </Link>
          </div>
          {!bypass && <UserButton />}
        </nav>
      </header>
      <BillingBanner />
      <main className="mx-auto max-w-7xl px-4 py-6">{children}</main>
    </div>
  );
}
