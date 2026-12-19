"use client";
import { useState } from "react";
import { useReverification, useUser } from "@clerk/nextjs";
import { isReverificationCancelledError } from "@clerk/nextjs/errors";
import { startGoogleConnect } from "@/lib/google-connect";

/** Needs ClerkProvider, so render it only when the calendar mode is "google". */
export function ConnectGoogleCalendar() {
  const { user, isLoaded } = useUser();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Clerk may ask the recruiter to confirm their identity before it changes a linked account.
  const start = useReverification(async (redirectUrl: string) => {
    if (!user) throw new Error("Sign in again to connect Google");
    return startGoogleConnect(user, redirectUrl);
  });

  // Set when Google or Clerk rejected the last attempt and sent the recruiter back here.
  const lastError = user?.externalAccounts.find((a) => a.provider === "google")?.verification?.error;
  const shown = error ?? lastError?.longMessage ?? lastError?.message;

  async function connect() {
    setBusy(true);
    setError(null);
    try {
      // Stay busy on success: the browser is leaving for Google.
      window.location.assign(await start(window.location.origin + window.location.pathname));
    } catch (err) {
      if (!(err instanceof Error && isReverificationCancelledError(err))) {
        setError(err instanceof Error ? err.message : "Could not start the Google connection");
      }
      setBusy(false);
    }
  }

  return (
    <div className="mt-3">
      <button
        type="button"
        onClick={connect}
        disabled={!isLoaded || busy}
        className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50"
      >
        {busy ? "Opening Google…" : "Connect Google Calendar"}
      </button>
      <p className="mt-1 text-xs text-slate-600">Tick both calendar permissions when Google asks.</p>
      {shown && (
        <p role="alert" className="mt-1 text-sm text-red-700">
          {shown}
        </p>
      )}
    </div>
  );
}
