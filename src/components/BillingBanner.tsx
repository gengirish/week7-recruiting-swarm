"use client";
import Link from "next/link";
import useSWR from "swr";
import type { BillingDTO } from "@/lib/dto";
import { bannerFor } from "./billing-view";
import { fetcher } from "./fetcher";

/** Payment-trouble banner for the whole dashboard. Renders nothing while loading, on error, or when all is well. */
export function BillingBanner() {
  const { data, error } = useSWR<BillingDTO>("/api/billing", fetcher);
  if (error) return null;
  const banner = bannerFor(data);
  if (!banner) return null;
  return (
    <div
      data-testid="billing-banner"
      role="alert"
      className="border-b border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-900"
    >
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-3 gap-y-1">
        <span>{banner.text}</span>
        <Link
          href="/dashboard/billing"
          className="font-medium text-blue-700 underline hover:text-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
        >
          Go to Billing
        </Link>
      </div>
    </div>
  );
}
