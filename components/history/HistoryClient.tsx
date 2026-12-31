"use client";

import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useActiveProfile } from "@/components/layout/ActiveProfileProvider";
import { Badge, type BadgeVariant } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Field, inputClass } from "@/components/ui/Field";
import { MedicationNameWithDose } from "@/components/ui/MedicationNameWithDose";
import { getDoseLogHistory, type CalendarLogRow } from "@/lib/dose-logs";
import { getDoseChanges } from "@/lib/medications";
import { doseAtDate, withDoseAtDate } from "@/lib/dose-at-date";
import { getActiveMedications, getInactiveMedications } from "@/lib/medications";
import { getMissedGraceMinutes } from "@/lib/app-settings";
import { formatMedicationNameDose } from "@/lib/medication-label";
import { formatLate, isLate, localDateString, minutesLate, to12h } from "@/lib/utils";
import type { Medication } from "@/lib/types/medications";
import { EditDoseLogDialog, type EditableDoseLog } from "./EditDoseLogDialog";

const PAGE_SIZE = 25;
const ALL_MEDICATIONS = "all";

function defaultStartDate(): string {
  const d = new Date();
  d.setDate(d.getDate() - 30);
  return localDateString(d);
}

function badgeVariantFor(row: CalendarLogRow, graceMinutes: number): BadgeVariant {
  if (row.status === "taken") {
    return isLate(row, graceMinutes) ? "late" : "taken";
  }
  return row.status;
}

export function HistoryClient() {
  const { activeProfileId, isResolving } = useActiveProfile();
  const [selectedMedicationId, setSelectedMedicationId] = useState<string>(ALL_MEDICATIONS);
  const [startDate, setStartDate] = useState(defaultStartDate);
  const [endDate, setEndDate] = useState(localDateString);

  // A medication selected under a different profile no longer belongs
  // to what's visible now — reset to "All medications" rather than keep
  // querying that specific (now-hidden) medication's history. Adjusted
  // during render (React's documented pattern for "reset state when a
  // prop changes"), matching GroupModal's own use of the same pattern,
  // rather than a useEffect+setState.
  const [lastProfileId, setLastProfileId] = useState(activeProfileId);
  if (activeProfileId !== lastProfileId) {
    setLastProfileId(activeProfileId);
    setSelectedMedicationId(ALL_MEDICATIONS);
  }

  const activeMedicationsQuery = useQuery({
    queryKey: ["medications", "active", activeProfileId],
    queryFn: () => getActiveMedications(activeProfileId),
    enabled: !isResolving,
  });
  const inactiveMedicationsQuery = useQuery({
    queryKey: ["medications", "inactive", activeProfileId],
    queryFn: () => getInactiveMedications(activeProfileId),
    enabled: !isResolving,
  });
  const allMedications = useMemo(
    () => [...(activeMedicationsQuery.data ?? []), ...(inactiveMedicationsQuery.data ?? [])],
    [activeMedicationsQuery.data, inactiveMedicationsQuery.data],
  );

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-bold text-brand-navy">History</h1>

      <div className="flex flex-wrap gap-3">
        <Field label="Medication">
          <select
            className={inputClass}
            value={selectedMedicationId}
            onChange={(e) => setSelectedMedicationId(e.target.value)}
          >
            <option value={ALL_MEDICATIONS}>All medications</option>
            {allMedications.map((med) => (
              <option key={med.id} value={med.id}>
                {formatMedicationNameDose(med)}
                {!med.active ? " (inactive)" : ""}
              </option>
            ))}
          </select>
        </Field>
        <Field label="From">
          <input
            type="date"
            className={inputClass}
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
          />
        </Field>
        <Field label="To">
          <input
            type="date"
            className={inputClass}
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
          />
        </Field>
      </div>

      <HistoryList
        key={`${selectedMedicationId}|${startDate}|${endDate}|${activeProfileId ?? ""}`}
        medicationId={selectedMedicationId === ALL_MEDICATIONS ? undefined : selectedMedicationId}
        medicationIds={allMedications.map((m) => m.id)}
        startDate={startDate}
        endDate={endDate}
        medications={allMedications}
      />
    </div>
  );
}

interface HistoryListProps {
  medicationId: string | undefined;
  medicationIds: string[];
  startDate: string;
  endDate: string;
  medications: Medication[];
}

function HistoryList({
  medicationId,
  medicationIds,
  startDate,
  endDate,
  medications,
}: HistoryListProps) {
  const queryClient = useQueryClient();
  // "Load more" grows this and re-fetches from offset 0 up to the new
  // limit, rather than accumulating separately-fetched pages client
  // side — simpler (the query's data *is* the full visible list, no
  // effect/setState needed to merge pages) at the cost of re-fetching
  // already-seen rows on each click, an acceptable trade for this
  // app's realistic history sizes.
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [editing, setEditing] = useState<{ log: EditableDoseLog; medication: Medication } | null>(
    null,
  );

  const graceQuery = useQuery({
    queryKey: ["app-settings", "missed_grace_minutes"],
    queryFn: getMissedGraceMinutes,
  });
  const graceMinutes = graceQuery.data ?? 60;

  const pageQuery = useQuery({
    queryKey: [
      "dose-log-history",
      medicationId ?? ALL_MEDICATIONS,
      medicationIds,
      startDate,
      endDate,
      visibleCount,
    ],
    queryFn: () =>
      getDoseLogHistory({
        medicationId,
        medicationIds,
        startDate,
        endDate,
        limit: visibleCount,
        offset: 0,
      }),
  });

  // Complete (not date-bounded) change history, so each row shows the dose
  // that applied on its own day rather than the medication's current dose.
  const doseChangesQuery = useQuery({
    queryKey: ["dose-changes", medicationIds],
    queryFn: () => getDoseChanges(medicationIds),
    enabled: medicationIds.length > 0,
  });
  const doseChanges = useMemo(() => doseChangesQuery.data ?? [], [doseChangesQuery.data]);
  const entries = useMemo(
    () => withDoseAtDate(pageQuery.data ?? [], doseChanges),
    [pageQuery.data, doseChanges],
  );
  const hasMore = entries.length === visibleCount;

  function refreshFromStart() {
    queryClient.invalidateQueries({ queryKey: ["dose-log-history"] });
  }

  function handleEdit(row: CalendarLogRow) {
    const current = medications.find((m) => m.id === row.medication_id);
    if (!current) return;
    const medChanges = doseChanges.filter((c) => c.medication_id === current.id);
    setEditing({
      medication: doseAtDate(current, medChanges, row.scheduled_for_date),
      log: {
        id: row.id,
        status: row.status,
        scheduledForDate: row.scheduled_for_date,
        takenAt: row.taken_at,
        painLevel: row.pain_level,
        moodLevel: row.mood_level,
        note: row.note,
        deductedQuantity: row.deducted_quantity,
      },
    });
  }

  const isInitialLoading = pageQuery.isLoading && entries.length === 0;

  return (
    <div className="flex flex-col gap-3">
      {isInitialLoading ? (
        <p className="text-sm text-brand-text-muted">Loading…</p>
      ) : entries.length === 0 ? (
        <p className="text-sm text-brand-text-muted">No dose history for this filter.</p>
      ) : (
        <ol className="flex flex-col gap-2">
          {entries.map((row) => {
            const lateMin = row.status === "taken" ? minutesLate(row, graceMinutes) : null;
            const statusBadge = (
              <Badge variant={badgeVariantFor(row, graceMinutes)}>
                {row.status === "taken" && lateMin !== null
                  ? `Taken (${formatLate(lateMin)})`
                  : undefined}
              </Badge>
            );
            return (
              <li
                key={row.id}
                className="flex items-start justify-between gap-3 rounded-card border border-brand-border bg-brand-card p-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <MedicationNameWithDose
                      medication={row.medications}
                      className="min-w-0 break-words font-medium text-brand-text"
                    />
                  </div>
                  <div className="mt-1 sm:hidden">{statusBadge}</div>
                  <p className="text-sm text-brand-text-muted">
                    {row.scheduled_for_date} · {to12h(row.scheduled_time.slice(0, 5))}
                  </p>
                  {(row.pain_level !== null || row.mood_level !== null) && (
                    <p className="mt-1 text-xs text-brand-text-muted">
                      {row.pain_level !== null && <>Pain {row.pain_level}/10 </>}
                      {row.mood_level !== null && <>Mood {row.mood_level}/10</>}
                    </p>
                  )}
                  {row.note && <p className="mt-1 text-sm text-brand-text-muted">{row.note}</p>}
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1.5">
                  <div className="hidden sm:block">{statusBadge}</div>
                  <button
                    type="button"
                    onClick={() => handleEdit(row)}
                    className="text-xs text-brand-deep-blue hover:underline"
                  >
                    Edit
                  </button>
                </div>
              </li>
            );
          })}
        </ol>
      )}

      {hasMore && entries.length > 0 && (
        <Button
          type="button"
          variant="secondary"
          onClick={() => setVisibleCount((v) => v + PAGE_SIZE)}
          disabled={pageQuery.isFetching}
        >
          {pageQuery.isFetching ? "Loading…" : "Load more"}
        </Button>
      )}

      <EditDoseLogDialog
        log={editing?.log ?? null}
        medication={editing?.medication ?? null}
        onClose={() => setEditing(null)}
        onSaved={() => {
          toast.success("Dose entry updated");
          setEditing(null);
          refreshFromStart();
        }}
        onDeleted={() => {
          toast.success("Dose entry deleted");
          setEditing(null);
          refreshFromStart();
        }}
      />
    </div>
  );
}
