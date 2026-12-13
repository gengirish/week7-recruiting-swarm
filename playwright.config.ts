import { defineConfig } from "@playwright/test";
import { existsSync, readFileSync } from "fs";
import { resolve } from "path";

const E2E_PORT = process.env.E2E_PORT || "3100";
const baseURL = process.env.E2E_BASE_URL || `http://localhost:${E2E_PORT}`;

function loadEnvLocal(): Record<string, string> {
  const path = resolve(process.cwd(), ".env.local");
  const env: Record<string, string> = {};
  if (!existsSync(path)) return env;

  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    env[key] = val;
  }
  return env;
}

const localEnv = loadEnvLocal();
// E2E writes to the database, so prefer a throwaway one over the .env.local URL.
if (process.env.E2E_DATABASE_URL) {
  localEnv.DATABASE_URL = localEnv.DIRECT_URL = process.env.E2E_DATABASE_URL;
  process.env.DATABASE_URL = process.env.DIRECT_URL = process.env.E2E_DATABASE_URL;
}
// The webhook spec signs its own events; these are not real credentials.
const E2E_RAZORPAY = { RAZORPAY_WEBHOOK_SECRET: "e2e_webhook_secret", RAZORPAY_PLAN_ID_PRO: "plan_e2e_pro" };
Object.assign(process.env, E2E_RAZORPAY);
// Let the spec files see DATABASE_URL (they skip when it is missing).
if (!process.env.DATABASE_URL && localEnv.DATABASE_URL) process.env.DATABASE_URL = localEnv.DATABASE_URL;

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  retries: 0,
  workers: 1,
  reporter: "list",
  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  timeout: 240_000,
  expect: { timeout: 15_000 },
  webServer: {
    // E2E_BUILD=1 tests a production build. Use it when compiling routes on demand is slower than the 5s sleeps below.
    command:
      process.env.E2E_BUILD === "1"
        ? `npx next build && npx next start -p ${E2E_PORT}`
        : `npx next dev --turbopack -p ${E2E_PORT}`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: process.env.E2E_BUILD === "1" ? 900_000 : 180_000,
    env: {
      ...(process.env as Record<string, string>),
      ...localEnv,
      ...E2E_RAZORPAY,
      E2E_BYPASS_CLERK: "1",
      NEXT_PUBLIC_E2E_BYPASS: "1",
      FIXTURE_MODE: "1",
      WORKFLOW_SLEEP_OVERRIDE: "5s",
      APP_URL: baseURL,
    },
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
