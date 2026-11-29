"use client";

import { useState, useSyncExternalStore } from "react";
import type { ErrorCode } from "@/lib/api-response";

type Slot = { start: string; end: string };

function fmt(slot: Slot, tz: string) {
  const day = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: tz }).format(new Date(slot.start));
  const t = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz });
  return { day, time: `${t.format(new Date(slot.start))} - ${t.format(new Date(slot.end))}` };
}

export function SlotPicker(props: {
  token: string;
  slots: Slot[];
  booked: Slot | null;
  fallbackTimezone: string;
  meetUrl: string | null;
}) {
  // The candidate's own timezone on the client; the recruiter's during SSR (no hydration mismatch).
  const tz = useSyncExternalStore(
    () => () => {},
    () => Intl.DateTimeFormat().resolvedOptions().timeZone || props.fallbackTimezone,
    () => props.fallbackTimezone,
  );
  const [selected, setSelected] = useState<Slot | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState<Slot | null>(props.booked);

  async function submit() {
    if (!selected) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`/api/book/${props.token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slot: selected }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        code?: ErrorCode;
        details?: { booked?: Slot };
      };
      if (res.ok) {
        setConfirmed(selected);
      } else if (json.code === "ALREADY_BOOKED" && json.details?.booked) {
        setConfirmed(json.details.booked);
      } else {
        setError(json.error ?? "Something went wrong. Please try again.");
      }
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  if (confirmed) {
    const f = fmt(confirmed, tz);
    return (
      <div className="mt-5" data-testid="booking-confirmed">
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
          <p className="text-sm font-semibold text-emerald-800">{props.booked ? "Already booked" : "Booked"}</p>
          <p className="mt-1 text-base font-medium text-slate-900">{f.day}</p>
          <p className="text-sm text-slate-700">{f.time}</p>
          <p className="mt-1 text-xs text-slate-500">Times shown in {tz}</p>
        </div>
        <p className="mt-3 text-sm text-slate-600">
          A calendar invitation with the meeting link will arrive by email shortly.
        </p>
        {props.meetUrl && (
          <a className="mt-2 inline-block text-sm font-medium text-blue-600 underline" href={props.meetUrl}>
            Meeting link
          </a>
        )}
      </div>
    );
  }

  if (props.slots.length === 0) {
    return <p className="mt-5 text-sm text-slate-600">No times are available right now. Please reply to the recruiter.</p>;
  }

  return (
    <div className="mt-5">
      <p className="mb-2 text-xs text-slate-500">Times shown in {tz}</p>
      <ul className="space-y-2" role="radiogroup" aria-label="Available interview times">
        {props.slots.map((s) => {
          const f = fmt(s, tz);
          const active = selected?.start === s.start;
          return (
            <li key={s.start}>
              <button
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setSelected(s)}
                className={`w-full rounded-xl border px-4 py-3 text-left transition ${
                  active ? "border-blue-600 bg-blue-50 ring-2 ring-blue-200" : "border-slate-200 bg-white hover:border-slate-300"
                }`}
              >
                <span className="block text-sm font-medium text-slate-900">{f.day}</span>
                <span className="block text-sm text-slate-600">{f.time}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {error && (
        <p role="alert" className="mt-3 text-sm text-red-600">
          {error}
        </p>
      )}
      <button
        type="button"
        disabled={!selected || submitting}
        onClick={submit}
        className="mt-4 w-full rounded-xl bg-blue-600 px-4 py-3 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
      >
        {submitting ? "Booking..." : "Confirm this time"}
      </button>
    </div>
  );
}
