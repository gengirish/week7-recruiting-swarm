import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const url = process.env.TEST_DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:5544/recruiting";
// These tests delete rows. Never let them reach a hosted database.
if (!["127.0.0.1", "localhost"].includes(new URL(url).hostname)) {
  throw new Error("TEST_DATABASE_URL must point at a local database");
}

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    environment: "node",
    include: ["tests/integration/**/*.test.ts"],
    env: { DATABASE_URL: url, DIRECT_URL: url },
    testTimeout: 30_000,
  },
});
