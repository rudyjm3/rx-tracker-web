"use client";

import { cn } from "@/lib/cn";
import { formatDate, to12h } from "@/lib/utils";
import type { AffectedLogAction } from "@/lib/dose-logs";
import type { DoseLog } from "@/lib/types/medications";

export type AffectedChoices = Record<string, AffectedLogAction>;

const STATUS_LABEL: Record<DoseLog["status"], string> = {
  taken: "Taken",
  missed: "Missed",
  skipped: "Skipped",
};

// Total stock a set of choices would put back: skipping or deleting a taken
// dose restores what it deducted.
export function stockRestored(logs: DoseLog[], choices: AffectedChoices): number {
  return logs.reduce((sum, log) => {
    const action = choices[log.id] ?? "keep";
    if (log.status === "taken" && action !== "keep") return sum + Number(log.deducted_quantity ?? 0);
    return sum;
  }, 0);
}

interface AffectedDosesReviewProps {
  logs: DoseLog[];
  choices: AffectedChoices;
  onChange: (choices: AffectedChoices) => void;
  inventoryUnit?: string;
  inventoryEnabled: boolean;
}

export function AffectedDosesReview({
  logs,
  choices,
  onChange,
  inventoryUnit,
  inventoryEnabled,
}: AffectedDosesReviewProps) {
  const restored = stockRestored(logs, choices);
  const set = (id: string, action: AffectedLogAction) => onChange({ ...choices, [id]: action });
  const setAll = (action: AffectedLogAction) =>
    onChange(Object.fromEntries(logs.map((l) => [l.id, l.status === "taken" || action !== "skip" ? action : "keep"])));

  return (
    <div className="flex flex-col gap-2 rounded-control border border-brand-border p-3">
      <div>
        <p className="text-sm font-medium text-brand-text">
          {logs.length} {logs.length === 1 ? "dose is" : "doses are"} logged after this date
        </p>
        <p className="text-xs text-brand-text-muted">
          Keep what you really took. Change the rest if you stopped sooner.
        </p>
      </div>
      <div className="flex gap-2 text-xs">
        <button type="button" className="text-brand-blue underline" onClick={() => setAll("keep")}>
          Keep all
        </button>
        <button type="button" className="text-brand-blue underline" onClick={() => setAll("skip")}>
          Mark taken ones skipped
        </button>
        <button type="button" className="text-brand-blue underline" onClick={() => setAll("delete")}>
          Delete all
        </button>
      </div>
      <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto">
        {logs.map((log) => (
          <li key={log.id} className="flex items-center justify-between gap-2 text-xs text-brand-text">
            <span>
              {formatDate(log.scheduled_for_date)} · {to12h(log.scheduled_time)} — {STATUS_LABEL[log.status]}
            </span>
            <select
              aria-label={`Action for the ${log.scheduled_for_date} ${log.scheduled_time} dose`}
              value={choices[log.id] ?? "keep"}
              onChange={(e) => set(log.id, e.target.value as AffectedLogAction)}
              className="rounded-control border border-brand-border px-2 py-1 text-xs"
            >
              <option value="keep">{log.status === "taken" ? "Keep as taken" : "Keep"}</option>
              {log.status === "taken" && <option value="skip">Mark skipped</option>}
              <option value="delete">Delete</option>
            </select>
          </li>
        ))}
      </ul>
      {restored > 0 && inventoryEnabled && (
        <p className={cn("text-xs text-status-warning")}>
          This puts {restored} {inventoryUnit || "units"} back in your count. Only use it if you did not
          actually take the dose.
        </p>
      )}
    </div>
  );
}
