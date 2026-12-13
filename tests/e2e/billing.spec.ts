import { createHmac, randomUUID } from "crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { resolve } from "path";
import { PLANS } from "../../src/lib/plans";
import { E2E_RECRUITER_ID } from "../../src/lib/env";
import { setBillingState, withDb } from "./billing-state";

const JOB_ID = "seed_job_fullstack";
const JOB_URL = `/dashboard/jobs/${JOB_ID}`;
const RESUME = resolve(process.cwd(), "fixtures", "resumes", "sara-iqbal-data.pdf");

test.skip(!process.env.DATABASE_URL, "DATABASE_URL is not set: E2E needs a real Postgres.");

const applications = () => withDb((db) => db.application.count({ where: { jobId: JOB_ID } }));

/** Sends a Razorpay event signed with the E2E webhook secret, exactly as Razorpay would. */
async function sendEvent(
  request: APIRequestContext,
  event: string,
  i: { subId: string; status: string; at: number; start: number; end: number; paymentId?: string; signature?: string },
) {
  const body = JSON.stringify({
    entity: "event",
    event,
    created_at: i.at,
    payload: {
      subscription: {
        entity: {
          id: i.subId,
          entity: "subscription",
          plan_id: process.env.RAZORPAY_PLAN_ID_PRO,
          status: i.status,
          current_start: i.start,
          current_end: i.end,
          notes: { app: "recruiting-swarm", recruiterId: E2E_RECRUITER_ID },
        },
      },
      ...(i.paymentId && {
        payment: {
          entity: { id: i.paymentId, amount: PLANS.PRO.amountPaise, currency: "INR", status: "captured", created_at: i.at },
        },
      }),
    },
  });
  const signature = createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET!).update(body).digest("hex");
  return request.post("/api/webhooks/razorpay", {
    data: Buffer.from(body),
    headers: {
      "content-type": "application/json",
      "x-razorpay-signature": i.signature ?? signature,
      "x-razorpay-event-id": `evt_e2e_${randomUUID()}`,
    },
  });
}

test.describe.serial("billing", () => {
  const now = Math.floor(Date.now() / 1000);
  const cycle = { subId: `sub_e2e_${randomUUID()}`, start: now - 60, end: now + 30 * 86_400 };

  test.afterAll(() => setBillingState("free-new"));

  test("Free account over its quota cannot upload", async ({ page }) => {
    await setBillingState("free-over-limit");
    const before = await applications();

    await page.goto(JOB_URL);
    await page.getByTestId("upload-input").setInputFiles(RESUME);
    const notice = page.getByTestId("quota-notice");
    await expect(notice).toBeVisible();
    expect(await applications()).toBe(before);

    await notice.getByRole("link", { name: /upgrade/i }).click();
    await expect(page.getByTestId("billing-plan")).toContainText("Free");
    await expect(page.getByTestId("usage-meter")).toBeVisible();
  });

  test("an unsigned event changes nothing; a signed one unlocks Pro and uploads", async ({ page, request }) => {
    const activated = { ...cycle, status: "active", at: now, paymentId: `pay_e2e_${randomUUID()}` };
    const forged = await sendEvent(request, "subscription.charged", { ...activated, signature: "0".repeat(64) });
    expect(forged.status()).toBe(401);
    await page.goto("/dashboard/billing");
    await expect(page.getByTestId("billing-plan")).toContainText("Free");

    expect((await sendEvent(request, "subscription.charged", activated)).status()).toBe(200);
    await page.reload();
    await expect(page.getByTestId("billing-plan")).toContainText("Pro");
    await expect(page.getByText("₹999").first()).toBeVisible();

    const before = await applications();
    await page.goto(JOB_URL);
    await page.getByTestId("upload-input").setInputFiles(RESUME);
    await expect.poll(applications, { timeout: 30_000 }).toBe(before + 1);

    // The run is metered on the Pro period, and its reservation is fully returned.
    const period = () =>
      withDb(async (db) => {
        const p = await db.usagePeriod.findFirst({
          where: { recruiterId: E2E_RECRUITER_ID, periodStart: new Date(cycle.start * 1000) },
          include: { events: true },
        });
        const sum = p?.events.reduce((n, e) => n + e.inputTokens + e.outputTokens, 0) ?? 0;
        const drafted = p?.events.some((e) => e.operation === "DRAFT") ?? false;
        return { drafted, consistent: !!p && p.usedTokens === sum && sum > 0, reserved: p?.reservedTokens ?? -1 };
      });
    await expect.poll(period, { timeout: 90_000 }).toEqual({ drafted: true, consistent: true, reserved: 0 });
  });

  test("failed renewals warn the recruiter, then end Pro", async ({ page, request }) => {
    expect((await sendEvent(request, "subscription.pending", { ...cycle, status: "pending", at: now + 10 })).status()).toBe(200);
    await page.goto("/dashboard");
    await expect(page.getByTestId("billing-banner")).toBeVisible();

    expect((await sendEvent(request, "subscription.halted", { ...cycle, status: "halted", at: now + 20 })).status()).toBe(200);
    // A late, older event must not bring Pro back.
    expect((await sendEvent(request, "subscription.charged", { ...cycle, status: "active", at: now + 5 })).status()).toBe(200);
    await page.goto("/dashboard/billing");
    await expect(page.getByTestId("billing-plan")).toContainText("Free");
  });
});
