"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { useActiveProfile } from "@/components/layout/ActiveProfileProvider";
import { getMissedGraceMinutes } from "@/lib/app-settings";
import {
  backfillMonth,
  buildDayDetails,
  monthBounds,
  summarizeMonth,
  type CalendarDayDetail,
  type CalendarDayGroupSummary,
  type CalendarDayPendingMember,
  type CalendarDaySlot,
} from "@/lib/calendar";
import { getRunoutByDate, resolveQuantityPerDose } from "@/lib/schedule";
import { getCalendarLogs, getCalendarMarkers } from "@/lib/dose-logs";
import { doseAtDate } from "@/lib/dose-at-date";
import {
  getActiveMedications,
  getGroupMembers,
  getGroups,
  getInactiveMedications,
  getDoseChanges,
  getStatusEvents,
} from "@/lib/medications";
import { localDateString } from "@/lib/utils";
import { MonthGrid } from "./MonthGrid";
import { DayDetailDialog } from "./DayDetailDialog";
import {
  BulkEditDoseLogDialog,
  type BulkEditableDoseLog,
  type BulkPendingMember,
} from "./BulkEditDoseLogDialog";
import { EditDoseLogDialog, type EditableDoseLog } from "@/components/history/EditDoseLogDialog";
import { LogPastDoseModal } from "@/components/medications/log-past-dose/LogPastDoseModal";

function currentMonth(): string {
  return localDateString().slice(0, 7);
}

export function CalendarClient() {
  const queryClient = useQueryClient();
  const { activeProfileId, isResolving } = useActiveProfile();
  const router = useRouter();
  const searchParams = useSearchParams();
  const month = searchParams.get("m") ?? currentMonth();
  const bounds = monthBounds(month);
  const todayDate = localDateString();
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [editingSlot, setEditingSlot] = useState<CalendarDaySlot | null>(null);
  const [editingGroup, setEditingGroup] = useState<CalendarDayGroupSummary | null>(null);
  const [pendingLogMember, setPendingLogMember] = useState<CalendarDayPendingMember | null>(null);

  function navigateToMonth(nextMonth: string) {
    const params = new URLSearchParams(searchParams);
    params.set("m", nextMonth);
    router.push(`/calendar?${params.toString()}`);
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
  const groupsQuery = useQuery({
    queryKey: ["groups", activeProfileId],
    queryFn: () => getGroups(activeProfileId),
    enabled: !isResolving,
  });
  const groupMembersQuery = useQuery({
    queryKey: ["group-members"],
    queryFn: getGroupMembers,
  });
  const graceQuery = useQuery({
    queryKey: ["app-settings", "missed_grace_minutes"],
    queryFn: getMissedGraceMinutes,
  });

  // Covers active *and* inactive medications: a medication can be
  // discontinued and later resumed, so its being active right now
  // doesn't mean it was active for every past date — backfillMonth
  // checks each active medication's own history too, not just inactive
  // ones (see lib/calendar.ts).
  const allMedicationIds = useMemo(
    () => [
      ...(activeMedicationsQuery.data ?? []).map((m) => m.id),
      ...(inactiveMedicationsQuery.data ?? []).map((m) => m.id),
    ],
    [activeMedicationsQuery.data, inactiveMedicationsQuery.data],
  );
  const medicationListsLoaded =
    activeMedicationsQuery.data !== undefined && inactiveMedicationsQuery.data !== undefined;
  const statusEventsQuery = useQuery({
    queryKey: ["medication-status-events", allMedicationIds],
    queryFn: () => getStatusEvents(allMedicationIds),
    enabled: medicationListsLoaded,
  });

  const doseChangesQuery = useQuery({
    queryKey: ["dose-changes", allMedicationIds],
    queryFn: () => getDoseChanges(allMedicationIds),
    enabled: medicationListsLoaded,
  });

  const markersQuery = useQuery({
    queryKey: ["calendar-markers", bounds.monthStart, bounds.monthEnd, allMedicationIds],
    queryFn: () => getCalendarMarkers(bounds.monthStart, bounds.monthEnd, allMedicationIds),
    enabled: medicationListsLoaded,
  });
  const logsQuery = useQuery({
    queryKey: ["calendar-logs", bounds.monthStart, bounds.monthEnd, allMedicationIds],
    queryFn: () => getCalendarLogs(bounds.monthStart, bounds.monthEnd, allMedicationIds),
    enabled: medicationListsLoaded,
  });

  const graceMinutes = graceQuery.data ?? 60;

  // Re-finalize missed doses for every past date in the visible month
  // (including for medications discontinued partway through it), so
  // days aren't left permanently blank just because nobody had the app
  // open that day. Only invalidate when something actually changed, to
  // avoid the refetch-invalidate loop fixed on the dashboard (PR #3).
  useEffect(() => {
    if (
      !activeMedicationsQuery.data ||
      !inactiveMedicationsQuery.data ||
      !statusEventsQuery.data ||
      graceQuery.data == null
    ) {
      return;
    }
    // Cached schedule/group data is shown instantly on remount while it
    // refetches; backfilling from that stale copy writes missed rows for
    // times that no longer exist (e.g. a group time edited since).
    if (
      activeMedicationsQuery.isFetching ||
      inactiveMedicationsQuery.isFetching ||
      groupsQuery.isFetching ||
      groupMembersQuery.isFetching
    ) {
      return;
    }
    let cancelled = false;
    backfillMonth(
      bounds.monthStart,
      bounds.monthEnd,
      todayDate,
      activeMedicationsQuery.data,
      inactiveMedicationsQuery.data,
      groupsQuery.data ?? [],
      groupMembersQuery.data ?? [],
      statusEventsQuery.data,
      graceMinutes,
    )
      .then((didFinalize) => {
        if (!cancelled && didFinalize) {
          queryClient.invalidateQueries({
            queryKey: ["calendar-markers", bounds.monthStart, bounds.monthEnd],
          });
          queryClient.invalidateQueries({
            queryKey: ["calendar-logs", bounds.monthStart, bounds.monthEnd],
          });
        }
      })
      .catch(() => {
        // Best-effort — a transient failure just means this month's
        // backfill retries on the next load.
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    bounds.monthStart,
    bounds.monthEnd,
    todayDate,
    activeMedicationsQuery.data,
    inactiveMedicationsQuery.data,
    statusEventsQuery.data,
    graceQuery.data,
    activeMedicationsQuery.isFetching,
    inactiveMedicationsQuery.isFetching,
    groupsQuery.isFetching,
    groupMembersQuery.isFetching,
  ]);

  const allMedications = useMemo(
    () => [...(activeMedicationsQuery.data ?? []), ...(inactiveMedicationsQuery.data ?? [])],
    [activeMedicationsQuery.data, inactiveMedicationsQuery.data],
  );

  const dayDetails = useMemo<Record<string, CalendarDayDetail>>(() => {
    if (!logsQuery.data) return {};
    return buildDayDetails(
      bounds.monthStart,
      bounds.monthEnd,
      todayDate,
      logsQuery.data,
      graceMinutes,
      allMedications,
      groupsQuery.data ?? [],
      groupMembersQuery.data ?? [],
      statusEventsQuery.data ?? [],
      doseChangesQuery.data ?? [],
    );
  }, [
    bounds.monthStart,
    bounds.monthEnd,
    todayDate,
    logsQuery.data,
    graceMinutes,
    allMedications,
    groupsQuery.data,
    groupMembersQuery.data,
    statusEventsQuery.data,
    doseChangesQuery.data,
  ]);

  // Medications outside "required" adherence: as-needed, or opted out via
  // "Include in adherence tracking" (same rule as the dashboard/export).
  const asNeededIds = useMemo(
    () => new Set(allMedications.filter((m) => m.as_needed || !m.adherence_enabled).map((m) => m.id)),
    [allMedications],
  );
  const summary = useMemo(
    () => summarizeMonth(dayDetails, todayDate, asNeededIds),
    [dayDetails, todayDate, asNeededIds],
  );

  // Derived from the same medication/group queries as everything else, so a
  // logged dose or inventory edit (which invalidates ["medications"]) moves
  // the markers without any extra fetching.
  const runoutByDate = useMemo(
    () =>
      getRunoutByDate(
        activeMedicationsQuery.data ?? [],
        groupsQuery.data ?? [],
        groupMembersQuery.data ?? [],
        todayDate,
      ),
    [activeMedicationsQuery.data, groupsQuery.data, groupMembersQuery.data, todayDate],
  );

  const pendingLogMedication = pendingLogMember
    ? (allMedications.find((m) => m.id === pendingLogMember.medicationId) ?? null)
    : null;

  const editingMedicationNow = editingSlot
    ? (allMedications.find((m) => m.id === editingSlot.medicationId) ?? null)
    : null;
  // Show the dose that applied on the day being edited, not today's.
  const editingMedication =
    editingMedicationNow && selectedDate
      ? doseAtDate(
          editingMedicationNow,
          (doseChangesQuery.data ?? []).filter((c) => c.medication_id === editingMedicationNow.id),
          selectedDate,
        )
      : editingMedicationNow;
  const editingLog: EditableDoseLog | null =
    editingSlot && selectedDate
      ? {
          id: editingSlot.logId,
          status: editingSlot.status,
          scheduledForDate: selectedDate,
          takenAt: editingSlot.takenAt,
          painLevel: editingSlot.painLevel,
          moodLevel: editingSlot.moodLevel,
          note: editingSlot.note,
          deductedQuantity: editingSlot.deductedQuantity,
        }
      : null;

  // Every member's dose_logs row for the group being bulk-edited, on the
  // selected day — one entry per medication in the group (each medication
  // contributes at most one shared-group slot per day, since a medication
  // belongs to at most one group and its group-owned schedule time is
  // single-valued).
  const editingGroupLogs: BulkEditableDoseLog[] =
    editingGroup && selectedDate
      ? editingGroup.medications.flatMap((med) => {
          const medication = allMedications.find((m) => m.id === med.medicationId);
          if (!medication) return [];
          return med.slots.map((slot) => ({
            logId: slot.logId,
            medicationId: med.medicationId,
            medicationName: med.name,
            status: slot.status,
            scheduledForDate: selectedDate,
            takenAt: slot.takenAt,
            painLevel: slot.painLevel,
            moodLevel: slot.moodLevel,
            deductedQuantity: slot.deductedQuantity,
            quantityPerDose: medication.quantity_per_dose,
            inventoryEnabled: medication.inventory_enabled,
          }));
        })
      : [];

  // Group members with no row yet (e.g. an as-needed supplement bundled in
  // the group) — "Edit all" covers them too, at the group's slot time that
  // day: the time its logged members sit at, else the group's own time.
  const editingGroupPending: BulkPendingMember[] =
    editingGroup && selectedDate
      ? editingGroup.pendingAsNeeded.flatMap((member) => {
          const medication = allMedications.find((m) => m.id === member.medicationId);
          if (!medication) return [];
          const scheduledTime =
            editingGroup.medications[0]?.slots[0]?.time ??
            (groupsQuery.data ?? [])
              .find((g) => g.id === editingGroup.groupId)
              ?.scheduled_time.slice(0, 5);
          if (!scheduledTime) return [];
          const membership = (groupMembersQuery.data ?? []).find(
            (gm) => gm.group_id === editingGroup.groupId && gm.medication_id === medication.id,
          );
          return [
            {
              medication,
              scheduledForDate: selectedDate,
              scheduledTime,
              quantityPerDose: resolveQuantityPerDose({
                medication,
                scheduleTimeQuantityOverride: null,
                groupMemberQuantityOverride: membership?.quantity_per_dose ?? null,
              }),
            },
          ];
        })
      : [];

  function refreshCalendarData() {
    // Logging/editing doses can change inventory (nested in medications).
    queryClient.invalidateQueries({ queryKey: ["medications"] });
    queryClient.invalidateQueries({
      queryKey: ["calendar-markers", bounds.monthStart, bounds.monthEnd],
    });
    queryClient.invalidateQueries({
      queryKey: ["calendar-logs", bounds.monthStart, bounds.monthEnd],
    });
  }

  const isLoading =
    isResolving ||
    activeMedicationsQuery.isLoading ||
    inactiveMedicationsQuery.isLoading ||
    groupsQuery.isLoading ||
    groupMembersQuery.isLoading ||
    markersQuery.isLoading ||
    logsQuery.isLoading;

  if (isLoading) {
    return <p className="text-brand-text-muted">Loading calendar…</p>;
  }

  return (
    <div className="flex flex-col gap-6">
      <MonthGrid
        month={month}
        todayDate={todayDate}
        markers={markersQuery.data ?? {}}
        dayDetails={dayDetails}
        asNeededIds={asNeededIds}
        summary={summary}
        runoutByDate={runoutByDate}
        onNavigate={navigateToMonth}
        onSelectDay={setSelectedDate}
      />
      <DayDetailDialog
        day={selectedDate ? (dayDetails[selectedDate] ?? null) : null}
        runouts={selectedDate ? (runoutByDate[selectedDate] ?? []) : []}
        onClose={() => setSelectedDate(null)}
        onEditSlot={setEditingSlot}
        onEditGroup={setEditingGroup}
        onLogPending={setPendingLogMember}
      />
      {pendingLogMedication && (
        <LogPastDoseModal
          open={pendingLogMember !== null}
          onOpenChange={(open) => {
            if (!open) setPendingLogMember(null);
          }}
          medication={pendingLogMedication}
          initialDate={selectedDate ?? undefined}
          onLogged={refreshCalendarData}
        />
      )}
      <EditDoseLogDialog
        log={editingLog}
        medication={editingMedication}
        onClose={() => setEditingSlot(null)}
        onSaved={() => {
          toast.success("Dose entry updated");
          setEditingSlot(null);
          refreshCalendarData();
        }}
        onDeleted={() => {
          toast.success("Dose entry deleted");
          setEditingSlot(null);
          refreshCalendarData();
        }}
      />
      <BulkEditDoseLogDialog
        groupName={editingGroup?.groupName ?? null}
        logs={editingGroupLogs}
        pending={editingGroupPending}
        onClose={() => setEditingGroup(null)}
        onSaved={() => {
          toast.success("Group dose entries updated");
          setEditingGroup(null);
          refreshCalendarData();
        }}
      />
    </div>
  );
}
