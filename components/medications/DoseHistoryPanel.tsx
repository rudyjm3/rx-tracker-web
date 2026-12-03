"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  getDoseHistory,
  updateDoseChangeDate,
  updateStatusEventDate,
  type DoseHistoryEntry,
} from "@/lib/medications";
import { localDateFromTimestamp, formatDate } from "@/lib/utils";
import { isFutureLocalDate, todayLocalDate } from "@/lib/effective-date";
import { inputClass } from "@/components/ui/Field";
import { Button } from "@/components/ui/Button";

function EditDateRow({
  entry,
  medicationId,
  onDone,
}: {
  entry: DoseHistoryEntry;
  medicationId: string;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const [date, setDate] = useState(localDateFromTimestamp(entry.at));

  const mutation = useMutation({
    mutationFn: () =>
      entry.type === "dose_change"
        ? updateDoseChangeDate(entry.data.id, date)
        : updateStatusEventDate(entry.data.id, entry.data.event, date),
    onSuccess: async () => {
      toast.success("Date updated");
      await queryClient.invalidateQueries({ queryKey: ["dose-history", medicationId] });
      await queryClient.invalidateQueries({ queryKey: ["medications"] });
      for (const key of ["dose-changes", "medication-status-events", "calendar-logs", "calendar-markers", "dose-log-history"]) {
        queryClient.invalidateQueries({ queryKey: [key] });
      }
      onDone();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Couldn't update the date");
    },
  });

  const valid = date !== "" && !isFutureLocalDate(date);

  return (
    <span className="mt-1 flex flex-wrap items-center gap-2">
      <input
        type="date"
        className={inputClass}
        value={date}
        max={todayLocalDate()}
        onChange={(e) => setDate(e.target.value)}
        aria-label="New date"
      />
      <Button size="compact" disabled={!valid || mutation.isPending} onClick={() => mutation.mutate()}>
        {mutation.isPending ? "Saving…" : "Save"}
      </Button>
      <Button size="compact" variant="ghost" onClick={onDone}>
        Cancel
      </Button>
    </span>
  );
}

export function DoseHistoryPanel({ medicationId }: { medicationId: string }) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const { data: entries, isLoading } = useQuery({
    queryKey: ["dose-history", medicationId],
    queryFn: () => getDoseHistory(medicationId),
  });

  if (isLoading) {
    return <p className="text-xs text-brand-text-muted">Loading history…</p>;
  }

  if (!entries || entries.length === 0) {
    return <p className="text-xs text-brand-text-muted">No dose history yet.</p>;
  }

  return (
    <ul className="flex flex-col gap-2">
      {entries.map((entry) => {
        const id = `${entry.type}-${entry.data.id}`;
        return (
          <li key={id} className="text-xs text-brand-text">
            <span className="text-brand-text-muted">
              {formatDate(localDateFromTimestamp(entry.at))} —{" "}
            </span>
            {entry.type === "dose_change" ? (
              <span>
                Dose changed
                {entry.data.old_dose_amount != null &&
                  ` from ${entry.data.old_dose_amount}${entry.data.old_dose_unit}`}
                {entry.data.new_dose_amount != null &&
                  ` to ${entry.data.new_dose_amount}${entry.data.new_dose_unit}`}
                {entry.data.comment && ` — ${entry.data.comment}`}
              </span>
            ) : (
              <span>
                {entry.data.event === "discontinued" ? "Discontinued" : "Resumed"}
                {entry.data.reason && ` — ${entry.data.reason}`}
                {entry.data.comment && ` (${entry.data.comment})`}
              </span>
            )}{" "}
            {editingId !== id && (
              <button
                type="button"
                className="text-brand-blue underline"
                onClick={() => setEditingId(id)}
              >
                Edit date
              </button>
            )}
            {editingId === id && (
              <EditDateRow entry={entry} medicationId={medicationId} onDone={() => setEditingId(null)} />
            )}
          </li>
        );
      })}
    </ul>
  );
}
