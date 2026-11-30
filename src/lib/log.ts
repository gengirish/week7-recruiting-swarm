/** Best-effort structured logging for side effects. Never throws. */
export function logEvent(scope: string, event: string, data: Record<string, unknown> = {}) {
  try {
    console.log(JSON.stringify({ scope, event, ts: new Date().toISOString(), ...data }));
  } catch {
    console.log(`[${scope}] ${event}`);
  }
}

export function logError(scope: string, event: string, err: unknown, data: Record<string, unknown> = {}) {
  const message = err instanceof Error ? err.message : String(err);
  try {
    console.error(JSON.stringify({ scope, event, error: message, ts: new Date().toISOString(), ...data }));
  } catch {
    console.error(`[${scope}] ${event}: ${message}`);
  }
}
