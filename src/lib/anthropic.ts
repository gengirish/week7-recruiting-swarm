import Anthropic from "@anthropic-ai/sdk";
import { isAnthropicConfigured } from "@/lib/env";

export const CLAUDE_MODEL = "claude-sonnet-5-5";

let client: Anthropic | null = null;
let override: Anthropic | null | undefined;

/** Returns null when Anthropic is not configured (or FIXTURE_MODE=1). Never throws at import time. */
export function getAnthropic(): Anthropic | null {
  if (override !== undefined) return override;
  if (!isAnthropicConfigured()) return null;
  if (!client) client = new Anthropic();
  return client;
}

/** Test hook: inject a fake client. Pass undefined to restore normal behaviour. */
export function __setAnthropicForTests(fake: Anthropic | null | undefined) {
  override = fake;
}
