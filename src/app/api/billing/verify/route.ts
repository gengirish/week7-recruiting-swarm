import { z } from "zod";
import { fail, ok, withErrors } from "@/lib/api";
import { getRecruiterId } from "@/lib/auth";
import { applySubscription, fetchedStateTime, getBilling, type RazorpaySubscription } from "@/lib/billing";
import { isRazorpayConfigured } from "@/lib/env";
import { prisma } from "@/lib/prisma";
import { callProvider, getRazorpay, PaymentProviderError, verifyCheckoutSignature } from "@/lib/razorpay";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BodySchema = z.object({
  razorpay_payment_id: z.string().min(1).max(100),
  razorpay_subscription_id: z.string().min(1).max(100),
  razorpay_signature: z.string().min(1).max(200),
});

export const POST = withErrors(async (req: Request) => {
  const recruiterId = await getRecruiterId();
  if (!recruiterId) return fail("UNAUTHORIZED", "Unauthorized");
  const rzp = isRazorpayConfigured() ? getRazorpay() : null;
  if (!rzp) return fail("NOT_CONFIGURED", "Billing is not configured");

  const body = BodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) {
    return fail("VALIDATION_FAILED", "Invalid payment confirmation", { details: body.error.issues });
  }
  const { razorpay_payment_id: paymentId, razorpay_subscription_id: subscriptionId, razorpay_signature: signature } = body.data;

  if (!verifyCheckoutSignature({ paymentId, subscriptionId, signature })) {
    return fail("INVALID_SIGNATURE", "Invalid payment signature");
  }

  const sub = await prisma.subscription.findFirst({
    where: { razorpaySubscriptionId: subscriptionId, recruiterId },
    select: { id: true },
  });
  if (!sub) return fail("NO_SUBSCRIPTION", "No matching subscription");

  // Taken before the fetch and backdated (see fetchedStateTime), so an event for the same moment still wins.
  const reportedAt = fetchedStateTime();
  let entity: RazorpaySubscription;
  try {
    entity = await callProvider("subscriptions.fetch", () => rzp.subscriptions.fetch(subscriptionId));
  } catch (err) {
    if (err instanceof PaymentProviderError) return fail("PAYMENT_PROVIDER_ERROR", "Could not reach the payment provider. Try again.");
    throw err;
  }
  await prisma.$transaction((tx) => applySubscription(tx, entity, reportedAt));
  return ok(await getBilling(recruiterId));
});
