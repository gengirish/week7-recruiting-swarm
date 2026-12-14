/**
 * Creates (or finds) the monthly Pro plan in the Razorpay account the keys belong to.
 * Needs only RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET. Run with `npm run razorpay:setup`; add `-- --live` for live keys.
 */
import Razorpay from "razorpay";
import { PLANS } from "../src/lib/plans";
import { findOrCreateProPlan, razorpayMode, WEBHOOK_EVENTS, WEBHOOK_PATH } from "../src/lib/razorpay";

async function main() {
  const keyId = (process.env.RAZORPAY_KEY_ID ?? "").trim();
  const keySecret = (process.env.RAZORPAY_KEY_SECRET ?? "").trim();
  if (!keyId || !keySecret) throw new Error("Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET first.");

  const mode = razorpayMode(keyId);
  if (!mode) throw new Error("RAZORPAY_KEY_ID must start with rzp_test_ or rzp_live_.");
  if (mode === "live" && !process.argv.includes("--live")) {
    throw new Error("These are LIVE keys. Re-run with --live to create a plan in live mode.");
  }
  console.log(`Razorpay mode: ${mode}`);

  const client = new Razorpay({ key_id: keyId, key_secret: keySecret });
  const { planId, created } = await findOrCreateProPlan(client);
  console.log(`${created ? "Created" : "Found existing"} monthly plan for ${PLANS.PRO.name} (${PLANS.PRO.amountPaise} paise).`);
  console.log("");
  console.log("Add this to .env.local and to your hosting environment:");
  console.log(`RAZORPAY_PLAN_ID_PRO=${planId}`);
  console.log("");
  console.log("Webhook (Razorpay Dashboard > Account & Settings > Webhooks):");
  console.log(`  URL: <your app URL>${WEBHOOK_PATH}`);
  console.log("  Secret: choose one and set it as RAZORPAY_WEBHOOK_SECRET");
  console.log("  Events to select:");
  for (const e of WEBHOOK_EVENTS) console.log(`    ${e}`);
}

main().catch((err) => {
  // Print only a message: the SDK's rejection objects can carry request details.
  const message = err instanceof Error ? err.message : ((err as { error?: { description?: string } })?.error?.description ?? "request failed");
  console.error(message);
  process.exit(1);
});
