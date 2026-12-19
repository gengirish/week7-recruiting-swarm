"use client";
import { useState } from "react";
import useSWR from "swr";
import type { SettingsDTO } from "@/lib/dto";
import { ConnectGoogleCalendar } from "./ConnectGoogleCalendar";
import { fetcher, send } from "./fetcher";
import { cn } from "@/lib/utils";

const input =
  "mt-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-blue-600";

const FALLBACK_ZONES = ["UTC", "Asia/Kolkata", "America/New_York", "America/Los_Angeles", "Europe/London", "Europe/Berlin"];

function timezones(current: string): string[] {
  let list: string[] = [];
  try {
    list = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch {
    /* unsupported */
  }
  if (!list.length) list = FALLBACK_ZONES;
  return list.includes(current) ? list : [current, ...list];
}

const MODE_STYLE = {
  google: "bg-emerald-100 text-emerald-800",
  fixture: "bg-amber-100 text-amber-900",
  unconfigured: "bg-slate-200 text-slate-700",
} as const;

export function SettingsForm() {
  const { data, error, mutate } = useSWR<SettingsDTO>("/api/settings", fetcher);
  if (error) {
    return (
      <p role="alert" className="text-sm text-red-700">
        {error instanceof Error ? error.message : "Failed to load settings"}
      </p>
    );
  }
  if (!data) return <p className="text-sm text-slate-500">Loading…</p>;
  return <SettingsInner data={data} onSaved={(next) => mutate(next, { revalidate: false })} />;
}

function SettingsInner({ data, onSaved }: { data: SettingsDTO; onSaved: (s: SettingsDTO) => unknown }) {
  const [form, setForm] = useState<Omit<SettingsDTO, "calendar">>({
    timezone: data.timezone,
    workdayStartHour: data.workdayStartHour,
    workdayEndHour: data.workdayEndHour,
    interviewMinutes: data.interviewMinutes,
  });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const cal = data.calendar;
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm({ ...form, [k]: v });
  const invalid = form.workdayEndHour <= form.workdayStartHour || form.interviewMinutes < 15;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const next = await send<SettingsDTO>("/api/settings", "PUT", form);
      await onSaved(next);
      setMsg({ ok: true, text: "Settings saved" });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : "Save failed" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-2xl space-y-5">
      <section className="rounded-lg border border-slate-200 bg-white p-5">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">Google Calendar</h2>
          <span className={cn("rounded-full px-2 py-0.5 text-xs font-medium", MODE_STYLE[cal.mode])}>
            mode: {cal.mode}
          </span>
        </div>
        <p className="mt-2 text-sm text-slate-700">
          {cal.connected ? "Connected" : "Not connected"}
          {cal.connected && !cal.hasCalendarScope && " - calendar permissions missing, connect again and allow both"}
        </p>
        {cal.problem && <p className="mt-1 text-sm text-red-700">{cal.problem}</p>}
        {cal.mode === "google" && !(cal.connected && cal.hasCalendarScope) && <ConnectGoogleCalendar />}
        {cal.scopes.length > 0 && (
          <ul className="mt-2 flex flex-wrap gap-1">
            {cal.scopes.map((s) => (
              <li key={s} className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-700">
                {s}
              </li>
            ))}
          </ul>
        )}
      </section>

      <form onSubmit={save} className="space-y-4 rounded-lg border border-slate-200 bg-white p-5">
        <h2 className="text-sm font-semibold text-slate-900">Interview scheduling</h2>
        <div>
          <label htmlFor="tz" className="block text-sm font-medium text-slate-800">
            Timezone
          </label>
          <select id="tz" value={form.timezone} onChange={(e) => set("timezone", e.target.value)} className={`${input} w-72`}>
            {timezones(form.timezone).map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-wrap gap-4">
          <div>
            <label htmlFor="ws" className="block text-sm font-medium text-slate-800">
              Workday start (hour)
            </label>
            <input id="ws" type="number" min={0} max={23} value={form.workdayStartHour} onChange={(e) => set("workdayStartHour", Number(e.target.value))} className={`${input} w-24`} />
          </div>
          <div>
            <label htmlFor="we" className="block text-sm font-medium text-slate-800">
              Workday end (hour)
            </label>
            <input id="we" type="number" min={1} max={24} value={form.workdayEndHour} onChange={(e) => set("workdayEndHour", Number(e.target.value))} className={`${input} w-24`} />
          </div>
          <div>
            <label htmlFor="im" className="block text-sm font-medium text-slate-800">
              Interview length (min)
            </label>
            <input id="im" type="number" min={15} step={5} value={form.interviewMinutes} onChange={(e) => set("interviewMinutes", Number(e.target.value))} className={`${input} w-28`} />
          </div>
        </div>
        {invalid && <p className="text-sm text-red-700">End hour must be after start hour; interviews must be at least 15 minutes.</p>}
        {msg && (
          <p role={msg.ok ? "status" : "alert"} className={cn("text-sm", msg.ok ? "text-emerald-700" : "text-red-700")}>
            {msg.text}
          </p>
        )}
        <button
          type="submit"
          disabled={busy || invalid}
          className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50"
        >
          {busy ? "Saving…" : "Save settings"}
        </button>
      </form>
    </div>
  );
}
