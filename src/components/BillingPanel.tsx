"use client";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import type { BillingDTO, CheckoutDTO } from "@/lib/dto";
import { PLANS, formatPaise } from "@/lib/plans";
import { loadRazorpay, type RazorpayHandlerResponse } from "@/lib/razorpay-checkout";
import { cn } from "@/lib/utils";
import {
  ACTIVATION_GIVE_UP_MS,
  ACTIVATION_POLL_MS,
  ACTIVATION_SLOW_POLL_MS,
  canCancel,
  canUpgrade,
  cancelPrompt,
  formatDate,
  formatTokens,
  planStatusLine,
  type StatusTone,
} from "./billing-view";
import { ApiError, fetcher, send } from "./fetcher";
import { UsageMeter } from "./UsageMeter";

const card = "rounded-lg border border-slate-200 bg-white p-5";
const primaryBtn =
  "rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50";
const secondaryBtn =
  "rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50";
const dangerBtn =
  "rounded-md bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 disabled:opacity-50";

const TONE: Record<StatusTone, string> = {
  neutral: "text-slate-700",
  good: "text-emerald-700",
  warn: "text-amber-800",
  bad: "text-red-700",
};

type Phase = "idle" | "starting" | "open" | "verifying" | "activating" | "slow";

export function BillingPanel() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [notice, setNotice] = useState<{ kind: "status" | "alert"; text: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const giveUp = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { data, error, mutate } = useSWR<BillingDTO>("/api/billing", fetcher, {
    refreshInterval: (d) => {
      if (d?.quota.tier === "PRO") return 0;
      return phase === "activating" ? ACTIVATION_POLL_MS : phase === "slow" ? ACTIVATION_SLOW_POLL_MS : 0;
    },
  });

  // Pro has arrived: the "activating" phase is over (derived, so no state update is needed).
  const isPro = data?.quota.tier === "PRO";
  // "slow" counts too: the money is paid, so do not offer a second checkout.
  const activating = (phase === "activating" || phase === "slow") && !isPro;

  useEffect(() => {
    if (isPro && giveUp.current) {
      clearTimeout(giveUp.current);
      giveUp.current = null;
    }
  }, [isPro]);

  useEffect(() => {
    return () => {
      if (giveUp.current) clearTimeout(giveUp.current);
    };
  }, []);

  function startActivationPolling(text: string) {
    setPhase("activating");
    setNotice({ kind: "status", text });
    if (giveUp.current) clearTimeout(giveUp.current);
    giveUp.current = setTimeout(() => {
      setPhase((p) => (p === "activating" ? "slow" : p));
      setNotice({ kind: "status", text: "This can take a few minutes. Pro will appear here once the payment settles." });
    }, ACTIVATION_GIVE_UP_MS);
  }

  async function onPaid(r: RazorpayHandlerResponse) {
    setPhase("verifying");
    setNotice({ kind: "status", text: "Payment received. Confirming…" });
    try {
      const next = await send<BillingDTO>("/api/billing/verify", "POST", r);
      await mutate(next, { revalidate: false });
      if (next.quota.tier === "PRO") {
        setPhase("idle");
        setNotice({ kind: "status", text: "Pro is active." });
      } else {
        startActivationPolling("Payment received. Activating Pro…");
      }
    } catch {
      // The money has left the account, so do not say the payment failed.
      startActivationPolling("Payment received. We could not confirm it yet, so we are still checking.");
    }
  }

  async function upgrade() {
    setNotice(null);
    setPhase("starting");
    try {
      const checkout = await send<CheckoutDTO>("/api/billing/checkout", "POST");
      const Razorpay = await loadRazorpay();
      const rz = new Razorpay({
        key: checkout.keyId,
        subscription_id: checkout.subscriptionId,
        name: "Recruiting Swarm",
        description: "Pro, monthly",
        handler: (r) => void onPaid(r),
        modal: { ondismiss: () => setPhase((p) => (p === "open" ? "idle" : p)) },
      });
      setPhase("open");
      rz.open();
    } catch (e) {
      setPhase("idle");
      if (e instanceof ApiError && e.code === "ALREADY_SUBSCRIBED") {
        await mutate();
        setNotice({ kind: "alert", text: "You already have a subscription. We refreshed this page." });
      } else if (e instanceof ApiError) {
        setNotice({ kind: "alert", text: e.message });
      } else {
        setNotice({ kind: "alert", text: "Could not open the payment window. Check your connection and try again." });
      }
    }
  }

  async function cancel() {
    setCancelling(true);
    setNotice(null);
    try {
      const next = await send<BillingDTO>("/api/billing/cancel", "POST");
      await mutate(next, { revalidate: false });
      setConfirming(false);
      setNotice({ kind: "status", text: "Subscription cancelled." });
    } catch (e) {
      setNotice({ kind: "alert", text: e instanceof Error ? e.message : "Could not cancel. Try again." });
    } finally {
      setCancelling(false);
    }
  }

  if (error && !data) {
    return (
      <p role="alert" className="text-sm text-red-700">
        {error instanceof Error ? error.message : "Failed to load billing"}
      </p>
    );
  }
  if (!data) return <p className="text-sm text-slate-500">Loading…</p>;

  const plan = PLANS[data.quota.tier];
  const status = planStatusLine(data);
  const shownNotice =
    isPro && (phase === "activating" || phase === "slow") ? { kind: "status" as const, text: "Pro is active." } : notice;
  const checkoutBusy = phase === "starting" || phase === "open" || phase === "verifying" || activating;

  return (
    <div className="max-w-2xl space-y-5">
      <section data-testid="billing-plan" aria-labelledby="plan-heading" className={card}>
        <h2 id="plan-heading" className="text-sm font-semibold text-slate-900">
          Current plan
        </h2>
        <p className="mt-2 text-lg font-semibold text-slate-900">
          {plan.name}{" "}
          <span className="text-sm font-normal text-slate-600">
            {formatPaise(plan.amountPaise)}/month
          </span>
        </p>
        <p className={cn("mt-1 text-sm", TONE[status.tone])}>{status.text}</p>
      </section>

      <UsageMeter billing={data} />

      <section aria-labelledby="compare-heading" className={card}>
        <h2 id="compare-heading" className="text-sm font-semibold text-slate-900">
          Free and Pro
        </h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {([PLANS.FREE, PLANS.PRO] as const).map((p) => (
            <div
              key={p.tier}
              className={cn("rounded-md border p-3", p.tier === data.quota.tier ? "border-blue-600" : "border-slate-200")}
            >
              <p className="text-sm font-semibold text-slate-900">
                {p.name}
                {p.tier === data.quota.tier && <span className="ml-2 text-xs font-medium text-blue-700">Your plan</span>}
              </p>
              <p className="mt-1 text-sm text-slate-700">{formatPaise(p.amountPaise)}/month</p>
              <p className="text-sm text-slate-700">{formatTokens(p.tokensPerPeriod)} tokens each month</p>
            </div>
          ))}
        </div>

        {shownNotice && (
          <p role={shownNotice.kind} className={cn("mt-3 text-sm", shownNotice.kind === "alert" ? "text-red-700" : "text-slate-700")}>
            {shownNotice.text}
          </p>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-3">
          {canUpgrade(data) &&
            (data.checkoutEnabled ? (
              <button
                type="button"
                data-testid="upgrade-button"
                onClick={() => void upgrade()}
                disabled={checkoutBusy}
                className={primaryBtn}
              >
                {phase === "starting" ? "Opening…" : "Upgrade to Pro"}
              </button>
            ) : (
              <p className="text-sm text-slate-600">Payments are not set up yet.</p>
            ))}

          {canCancel(data) && !confirming && (
            <button type="button" data-testid="cancel-button" onClick={() => setConfirming(true)} className={secondaryBtn}>
              Cancel subscription
            </button>
          )}
        </div>

        {canCancel(data) && confirming && (
          <div role="group" aria-label="Confirm cancellation" className="mt-3 rounded-md border border-red-200 bg-red-50 p-3">
            <p className="text-sm text-red-900">{cancelPrompt(data)}</p>
            <div className="mt-2 flex gap-2">
              <button type="button" onClick={() => void cancel()} disabled={cancelling} className={dangerBtn}>
                {cancelling ? "Cancelling…" : "Yes, cancel"}
              </button>
              <button type="button" onClick={() => setConfirming(false)} disabled={cancelling} className={secondaryBtn}>
                Keep it
              </button>
            </div>
          </div>
        )}
      </section>

      {data.payments.length > 0 && (
        <section aria-labelledby="pay-heading" className={card}>
          <h2 id="pay-heading" className="text-sm font-semibold text-slate-900">
            Payment history
          </h2>
          <table className="mt-3 w-full text-left text-sm">
            <thead>
              <tr className="text-xs text-slate-500">
                <th scope="col" className="py-1 font-medium">Date</th>
                <th scope="col" className="py-1 font-medium">Amount</th>
                <th scope="col" className="py-1 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {data.payments.map((p) => (
                <tr key={p.id} className="border-t border-slate-100">
                  <td className="py-1.5 text-slate-700">{formatDate(p.paidAt)}</td>
                  <td className="py-1.5 text-slate-900">{formatPaise(p.amountPaise)}</td>
                  <td className="py-1.5 capitalize text-slate-700">{p.status.toLowerCase()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
