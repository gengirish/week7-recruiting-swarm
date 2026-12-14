import { fail, ok, withErrors } from "@/lib/api";
import { getRecruiterId } from "@/lib/auth";
import type { CheckoutDTO } from "@/lib/dto";
import { isRazorpayConfigured, razorpayProPlanId } from "@/lib/env";
import { applySubscription, fetchedStateTime } from "@/lib/billing";
import { LIVE_STATUSES, PRO_TOTAL_COUNT } from "@/lib/plans";
import { prisma } from "@/lib/prisma";
import { callProvider, getRazorpay, PaymentProviderError } from "@/lib/razorpay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withErrors(async () => {
  const recruiterId = await getRecruiterId();
  if (!recruiterId) return fail("UNAUTHORIZED", "Unauthorized");
  const rzp = isRazorpayConfigured() ? getRazorpay() : null;
  if (!rzp) return fail("NOT_CONFIGURED", "Billing is not configured");

  const planId = razorpayProPlanId();
  const keyId = (process.env.RAZORPAY_KEY_ID ?? "").trim();

  try {
    const result = await prisma.$transaction(
      async (tx) => {
        // One checkout at a time per recruiter, so a double click cannot create two subscriptions.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`billing-checkout:${recruiterId}`}))`;

        const subs = await tx.subscription.findMany({ where: { recruiterId }, orderBy: { createdAt: "desc" } });
        // CANCELLED with paid time left is not live, so it never blocks a new checkout.
        if (subs.some((s) => LIVE_STATUSES.includes(s.status))) return { alreadySubscribed: true as const };

        // A local CREATED row may already be paid at Razorpay with its webhook still on the way. Sync each one
        // first: creating another subscription then would charge the customer twice.
        let reusable: string | null = null;
        for (const pending of subs.filter((s) => s.status === "CREATED" && s.razorpayPlanId === planId)) {
          const remote = await callProvider("subscriptions.fetch", () => rzp.subscriptions.fetch(pending.razorpaySubscriptionId));
          if (remote.status === "created") {
            reusable ??= pending.razorpaySubscriptionId;
            continue;
          }
          await applySubscription(tx, remote, fetchedStateTime());
          const now = await tx.subscription.findUnique({
            where: { razorpaySubscriptionId: pending.razorpaySubscriptionId },
            select: { status: true },
          });
          // Returned, not thrown: a throw would roll back the sync we just did.
          if (now && LIVE_STATUSES.includes(now.status)) return { alreadySubscribed: true as const };
        }
        if (reusable) return { subscriptionId: reusable };

        const created = await callProvider("subscriptions.create", () =>
          rzp.subscriptions.create({
            plan_id: planId,
            total_count: PRO_TOTAL_COUNT,
            quantity: 1,
            customer_notify: 1,
            notes: { app: "recruiting-swarm", recruiterId },
          }),
        );
        await tx.subscription.create({
          data: { recruiterId, razorpaySubscriptionId: created.id, razorpayPlanId: planId, status: "CREATED" },
        });
        return { subscriptionId: created.id };
      },
      { maxWait: 10_000, timeout: 40_000 }, // holds the lock across up to two Razorpay calls
    );
    if ("alreadySubscribed" in result) return fail("ALREADY_SUBSCRIBED", "You already have an active subscription");
    return ok<CheckoutDTO>({ subscriptionId: result.subscriptionId, keyId });
  } catch (err) {
    if (err instanceof PaymentProviderError) return fail("PAYMENT_PROVIDER_ERROR", "Could not reach the payment provider. Try again.");
    throw err;
  }
});
