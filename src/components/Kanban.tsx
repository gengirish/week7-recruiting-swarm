"use client";
import type { ApplicationDTO } from "@/lib/dto";
import { KANBAN_COLUMNS } from "@/lib/stages";
import { ApplicationCard } from "./ApplicationCard";

export function Kanban({
  applications,
  onOpen,
  onRetry,
}: {
  applications: ApplicationDTO[];
  onOpen: (id: string) => void;
  onRetry: (id: string) => Promise<void>;
}) {
  return (
    <div className="flex gap-3 overflow-x-auto pb-4">
      {KANBAN_COLUMNS.map((col) => {
        const items = applications.filter((a) => col.stages.includes(a.stage));
        return (
          <section
            key={col.key}
            data-testid={`kanban-column-${col.key}`}
            aria-label={col.title}
            className="w-64 shrink-0 rounded-lg bg-slate-100 p-2"
          >
            <h2 className="flex items-center justify-between px-1 pb-2 text-xs font-semibold uppercase tracking-wide text-slate-600">
              {col.title}
              <span className="rounded-full bg-white px-2 py-0.5 tabular-nums text-slate-700">{items.length}</span>
            </h2>
            <div className="flex flex-col gap-2">
              {items.map((a) => (
                <ApplicationCard key={a.id} app={a} onOpen={() => onOpen(a.id)} onRetry={() => onRetry(a.id)} />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
