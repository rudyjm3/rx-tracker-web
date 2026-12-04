"use client";

import { useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { useActiveProfile } from "@/components/layout/ActiveProfileProvider";
import {
  getActiveMedications,
  getGroupMembers,
  getGroups,
  getInactiveMedications,
  getStatusEvents,
  reorderMedications,
} from "@/lib/medications";
import { deleteDraft, getDrafts } from "@/lib/drafts";
import { getLatestRefills } from "@/lib/inventory";
import { Button, buttonVariants } from "@/components/ui/Button";
import { cn } from "@/lib/cn";
import { localDateFromTimestamp } from "@/lib/utils";
import type { Medication, MedicationType } from "@/lib/types/medications";
import { MedicationCard } from "./MedicationCard";
import { SortableMedicationCard } from "./SortableMedicationCard";
import { GroupCard } from "./GroupCard";
import { GroupModal } from "./GroupModal";
import { DiscontinueModal } from "./DiscontinueModal";
import { RefillModal } from "./RefillModal";
import { MedicationTypeFilter } from "./MedicationTypeFilter";

type Tab = "active" | "inactive" | "groups";

const ALL_TYPES: Set<MedicationType> = new Set(["prescription", "otc", "supplement"]);

export function MedicationsListClient() {
  const queryClient = useQueryClient();
  const { activeProfileId, isResolving } = useActiveProfile();
  const [tab, setTab] = useState<Tab>("active");
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [typeFilter, setTypeFilter] = useState<Set<MedicationType>>(ALL_TYPES);
  // Deep link from the low-supply reminder / bell: /medications?refill=<id>
  // opens that medication's refill form directly, and closing it drops the
  // param so a refresh doesn't reopen it.
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const refillTargetId = searchParams.get("refill");
  // Deep link after starting a replacement medication:
  // /medications?endOld=<id>&lastDay=<date> opens that medication's
  // discontinue dialog preset to reason "Dose change" and the day before
  // the new one began.
  const endOldId = searchParams.get("endOld");
  const endOldLastDay = searchParams.get("lastDay") ?? undefined;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const activeQuery = useQuery({
    queryKey: ["medications", "active", activeProfileId],
    queryFn: () => getActiveMedications(activeProfileId),
    enabled: !isResolving,
  });
  const inactiveQuery = useQuery({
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
  const draftsQuery = useQuery({
    queryKey: ["drafts", activeProfileId],
    queryFn: () => getDrafts(activeProfileId),
    enabled: !isResolving,
  });

  const discardDraftMutation = useMutation({
    mutationFn: (id: string) => deleteDraft(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["drafts"] });
    },
  });

  const reorderMutation = useMutation({
    mutationFn: (orderedIds: string[]) => reorderMedications(orderedIds),
    // Optimistic update — reflect the new order immediately without
    // waiting on the round trip, so the drag doesn't visually snap back
    // before the mutation resolves.
    onMutate: async (orderedIds) => {
      await queryClient.cancelQueries({ queryKey: ["medications", "active", activeProfileId] });
      const previous = queryClient.getQueryData<Medication[]>([
        "medications",
        "active",
        activeProfileId,
      ]);
      if (previous) {
        const byId = new Map(previous.map((m) => [m.id, m]));
        const reordered = orderedIds
          .map((id) => byId.get(id))
          .filter((m): m is Medication => Boolean(m));
        const untouched = previous.filter((m) => !orderedIds.includes(m.id));
        queryClient.setQueryData(
          ["medications", "active", activeProfileId],
          [...reordered, ...untouched],
        );
      }
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(["medications", "active", activeProfileId], context.previous);
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["medications", "active", activeProfileId] });
    },
  });

  const activeMedications = useMemo(() => activeQuery.data ?? [], [activeQuery.data]);
  const inactiveMedications = useMemo(() => inactiveQuery.data ?? [], [inactiveQuery.data]);

  // One request for the whole visible list's latest refills instead of
  // one per card (see MedicationCard's latestRefill prop) — recomputed
  // only when the set of inventory-tracked medication ids actually
  // changes, not on every render.
  const inventoryMedicationIds = useMemo(
    () =>
      [...activeMedications, ...inactiveMedications]
        .filter((m) => m.inventory_enabled && m.current_quantity != null)
        .map((m) => m.id)
        .sort(),
    [activeMedications, inactiveMedications],
  );
  const latestRefillsQuery = useQuery({
    queryKey: ["latest-refills", inventoryMedicationIds],
    queryFn: () => getLatestRefills(inventoryMedicationIds),
    enabled: inventoryMedicationIds.length > 0,
  });
  const latestRefillsById = latestRefillsQuery.data ?? new Map();

  // New bottle/strength links, derived from the loaded lists; the status
  // events give "ended <date> (reason)" for replaced records.
  const allMedications = useMemo(
    () => [...activeMedications, ...inactiveMedications],
    [activeMedications, inactiveMedications],
  );
  const allMedicationIds = useMemo(
    () => allMedications.map((m) => m.id),
    [allMedications],
  );
  const hasReplacementLinks = allMedications.some((m) => m.replaces_medication_id);
  const statusEventsQuery = useQuery({
    queryKey: ["medication-status-events", allMedicationIds],
    queryFn: () => getStatusEvents(allMedicationIds),
    enabled: hasReplacementLinks,
  });
  const replacedByFor = (id: string) =>
    allMedications.find((m) => m.replaces_medication_id === id) ?? null;
  const replacesFor = (med: Medication) => {
    const old = med.replaces_medication_id
      ? allMedications.find((m) => m.id === med.replaces_medication_id)
      : undefined;
    if (!old) return null;
    const lastDiscontinue = (statusEventsQuery.data ?? [])
      .filter((e) => e.medication_id === old.id && e.event === "discontinued")
      .sort((a, b) => b.event_at.localeCompare(a.event_at))[0];
    return {
      medication: old,
      endedOn: !old.active && lastDiscontinue ? localDateFromTimestamp(lastDiscontinue.event_at) : null,
      reason: !old.active && lastDiscontinue ? lastDiscontinue.reason || null : null,
    };
  };

  const groups = groupsQuery.data ?? [];
  // getGroupMembers() returns memberships for every group regardless of
  // its active flag — deleteGroup() only soft-deletes the group row, it
  // doesn't remove membership rows. Filter to active groups here so a
  // deleted group's medications reappear as ungrouped instead of
  // vanishing (excluded from "ungrouped" but never rendered under any
  // group, since only active groups are iterated below).
  const activeGroupIds = new Set(groups.map((g) => g.id));
  const groupMembers = (groupMembersQuery.data ?? []).filter((m) =>
    activeGroupIds.has(m.group_id),
  );

  const filteredActiveMedications = useMemo(
    () => activeMedications.filter((m) => typeFilter.has(m.medication_type)),
    [activeMedications, typeFilter],
  );
  const filteredInactiveMedications = useMemo(
    () => inactiveMedications.filter((m) => typeFilter.has(m.medication_type)),
    [inactiveMedications, typeFilter],
  );

  if (isResolving || activeQuery.isLoading) {
    return <p className="text-brand-text-muted">Loading medications…</p>;
  }

  const refillTarget = refillTargetId
    ? (activeMedications.find((m) => m.id === refillTargetId && m.inventory_enabled) ?? null)
    : null;

  const endOldTarget = endOldId
    ? (activeMedications.find((m) => m.id === endOldId) ?? null)
    : null;

  const tabs: { key: Tab; label: string; count: number }[] = [
    { key: "active", label: "Active", count: activeMedications.length },
    { key: "inactive", label: "Inactive", count: inactiveMedications.length },
    { key: "groups", label: "Groups", count: groups.length },
  ];

  function groupDoseOverridesFor(medicationId: string) {
    return groupMembers
      .filter((member) => member.medication_id === medicationId)
      .flatMap((member) => {
        const group = groups.find((item) => item.id === member.group_id);
        return group
          ? [{ scheduled_time: group.scheduled_time, quantity_per_dose: member.quantity_per_dose }]
          : [];
      });
  }

  function groupNamesFor(medicationId: string) {
    return groupMembers
      .filter((member) => member.medication_id === medicationId)
      .flatMap((member) => groups.find((g) => g.id === member.group_id)?.name ?? []);
  }

  function membersOf(groupId: string) {
    const memberIds = groupMembers
      .filter((m) => m.group_id === groupId)
      .map((m) => m.medication_id);
    return activeMedications.filter((m) => memberIds.includes(m.id));
  }

  function handleActiveDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const ids = filteredActiveMedications.map((m) => m.id);
    const oldIndex = ids.indexOf(String(active.id));
    const newIndex = ids.indexOf(String(over.id));
    if (oldIndex === -1 || newIndex === -1) return;
    const reordered = [...ids];
    reordered.splice(oldIndex, 1);
    reordered.splice(newIndex, 0, String(active.id));
    
    // Merge the reordered visible subset back into the full active list:
    // every hidden (filtered-out) medication keeps its original slot and the
    // visible ones fill the remaining slots in their new order, so sort_order
    // stays unique and hidden medications never move.
    const reorderedSet = new Set(reordered);
    let visibleIdx = 0;
    const merged = activeMedications.map((m) =>
      reorderedSet.has(m.id) ? reordered[visibleIdx++] : m.id,
    );

    reorderMutation.mutate(merged);
  }

  return (
    <div className="flex flex-col gap-6">
      {draftsQuery.data && draftsQuery.data.length > 0 && (
        <div className="flex flex-col gap-2 rounded-card border border-status-warning/40 bg-status-warning/10 p-4">
          <span className="text-sm font-medium text-brand-text">
            You have unfinished medications
          </span>
          {draftsQuery.data.map((draft) => (
            <div key={draft.id} className="flex items-center justify-between">
              <span className="text-sm text-brand-text-muted">
                Draft updated {new Date(draft.updatedAt).toLocaleString()}
              </span>
              <div className="flex gap-2">
                <Link
                  href={`/medications/new?draft=${draft.id}`}
                  className="text-sm font-medium text-brand-deep-blue hover:underline"
                >
                  Continue
                </Link>
                <button
                  type="button"
                  onClick={() => discardDraftMutation.mutate(draft.id)}
                  className="text-sm text-status-danger hover:underline"
                >
                  Discard
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-2">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={cn(
                "rounded-control px-4 py-2 text-sm font-semibold transition-opacity",
                tab === t.key
                  ? "bg-gradient-brand text-white shadow-card"
                  : "border border-brand-border bg-white text-brand-navy hover:bg-brand-bg",
              )}
            >
              {t.label} ({t.count})
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          {tab !== "groups" && (
            <MedicationTypeFilter selected={typeFilter} onApply={setTypeFilter} />
          )}
          <Link href="/medications/new" className={cn(buttonVariants())}>
            + Add medication
          </Link>
        </div>
      </div>

      {tab === "active" &&
        (activeMedications.length === 0 ? (
          <p className="text-brand-text-muted">
            No medications yet. Add your first one to get started.
          </p>
        ) : filteredActiveMedications.length === 0 ? (
          <p className="text-brand-text-muted">
            No medications match the selected filter.
          </p>
        ) : (
          <div className="flex flex-col gap-4">
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={handleActiveDragEnd}
            >
              <SortableContext
                items={filteredActiveMedications.map((m) => m.id)}
                strategy={verticalListSortingStrategy}
              >
                {filteredActiveMedications.map((med) => (
                  <SortableMedicationCard
                    key={med.id}
                    medication={med}
                    groupDoseOverrides={groupDoseOverridesFor(med.id)}
                    groupNames={groupNamesFor(med.id)}
                    latestRefill={latestRefillsById.get(med.id) ?? null}
                    replaces={replacesFor(med)}
                    replacedBy={replacedByFor(med.id)}
                  />
                ))}
              </SortableContext>
            </DndContext>
          </div>
        ))}

      {tab === "inactive" &&
        (inactiveMedications.length === 0 ? (
          <p className="text-brand-text-muted">No inactive medications.</p>
        ) : filteredInactiveMedications.length === 0 ? (
          <p className="text-brand-text-muted">
            No medications match the selected filter.
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {filteredInactiveMedications.map((med) => (
              <MedicationCard
                key={med.id}
                medication={med}
                groupDoseOverrides={groupDoseOverridesFor(med.id)}
                latestRefill={latestRefillsById.get(med.id) ?? null}
                replaces={replacesFor(med)}
                replacedBy={replacedByFor(med.id)}
              />
            ))}
          </div>
        ))}

      {tab === "groups" && (
        <div className="flex flex-col gap-4">
          <div className="flex justify-end">
            <Button variant="secondary" onClick={() => setCreatingGroup(true)}>
              + New group
            </Button>
          </div>
          {groups.length === 0 ? (
            <p className="text-brand-text-muted">
              No groups yet. Create one to bundle medications taken together.
            </p>
          ) : (
            groups.map((group) => (
              <GroupCard
                key={group.id}
                group={group}
                members={membersOf(group.id)}
                memberOverrides={groupMembers.filter((m) => m.group_id === group.id)}
                doseOverridesFor={groupDoseOverridesFor}
                allActiveMedications={activeMedications}
                latestRefillsById={latestRefillsById}
              />
            ))
          )}
        </div>
      )}

      <GroupModal
        open={creatingGroup}
        onOpenChange={setCreatingGroup}
        availableMedications={activeMedications}
      />

      {refillTarget && (
        <RefillModal
          open
          onOpenChange={(open) => {
            if (!open) router.replace(pathname);
          }}
          medication={refillTarget}
          groupDoseOverrides={groupDoseOverridesFor(refillTarget.id)}
          mode="refill"
          replacedBy={replacedByFor(refillTarget.id)}
        />
      )}

      {endOldTarget && (
        <DiscontinueModal
          open
          onOpenChange={(open) => {
            if (!open) router.replace(pathname);
          }}
          medication={endOldTarget}
          initialReason="Dose change"
          initialLastDay={endOldLastDay}
        />
      )}
    </div>
  );
}
