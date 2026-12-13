import { fail, ok, withErrors } from "@/lib/api";
import { getRecruiterId } from "@/lib/auth";
import { applySubscription, fetchedStateTime, getBilling, type RazorpaySubscription } from "@/lib/billing";
import { isRazorpayConfigured } from "@/lib/env";
import { LIVE_STATUSES, TERMINAL_STATUSES } from "@/lib/plans";
import { prisma } from "@/lib/prisma";
import { callProvider, getRazorpay, PaymentProviderError } from "@/lib/razorpay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withErrors(async () => {
  const recruiterId = await getRecruiterId();
  if (!recruiterId) return fail("UNAUTHORIZED", "Unauthorized");
  const rzp = isRazorpayConfigured() ? getRazorpay() : null;
  if (!rzp) return fail("NOT_CONFIGURED", "Billing is not configured");

  const sub = await prisma.subscription.findFirst({
    where: { recruiterId, status: { in: LIVE_STATUSES } },
    orderBy: { createdAt: "desc" },
  });
  if (!sub) return fail("NO_SUBSCRIPTION", "No active subscription");

  const atCycleEnd = sub.status === "ACTIVE";
  if (atCycleEnd && sub.cancelAtPeriodEnd) return ok(await getBilling(recruiterId)); // already scheduled

  const reportedAt = fetchedStateTime();
  let entity: RazorpaySubscription;
  try {
    // An active plan keeps what was paid for; anything else (never charged, failing) stops now.
    entity = await callProvider("subscriptions.cancel", () => rzp.subscriptions.cancel(sub.razorpaySubscriptionId, atCycleEnd));
  } catch (err) {
    if (err instanceof PaymentProviderError) return fail("PAYMENT_PROVIDER_ERROR", "Could not reach the payment provider. Try again.");
    throw err;
  }

  await prisma.$transaction(async (tx) => {
    await applySubscription(tx, entity, reportedAt);
    if (atCycleEnd) {
      // Razorpay still reports "active" until the cycle ends, so the schedule is ours to record.
      await tx.subscription.updateMany({
        where: { id: sub.id, status: { notIn: TERMINAL_STATUSES } },
        data: { cancelAtPeriodEnd: true },
      });
    }
  });
  return ok(await getBilling(recruiterId));
});
