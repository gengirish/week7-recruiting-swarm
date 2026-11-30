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
    command: `npx next dev --turbopack -p ${E2E_PORT}`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 180_000,
    env: {
      ...(process.env as Record<string, string>),
      ...localEnv,
      E2E_BYPASS_CLERK: "1",
      NEXT_PUBLIC_E2E_BYPASS: "1",
      FIXTURE_MODE: "1",
      WORKFLOW_SLEEP_OVERRIDE: "5s",
      APP_URL: baseURL,
    },
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
