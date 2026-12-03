"use client";

import type { ComponentProps } from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical } from "lucide-react";
import type { Medication, MedicationRefill } from "@/lib/types/medications";
import type { GroupDoseOverride } from "@/lib/utils";
import { MedicationCard } from "./MedicationCard";

interface SortableMedicationCardProps {
  medication: Medication;
  groupDoseOverrides?: GroupDoseOverride[];
  latestRefill?: MedicationRefill | null;
  groupNames?: string[];
  replaces?: ComponentProps<typeof MedicationCard>["replaces"];
  replacedBy?: Medication | null;
}

export function SortableMedicationCard({
  medication,
  groupDoseOverrides,
  latestRefill,
  groupNames,
  replaces,
  replacedBy,
}: SortableMedicationCardProps) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: medication.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <div ref={setNodeRef} style={style}>
      <MedicationCard
        medication={medication}
        groupDoseOverrides={groupDoseOverrides}
        latestRefill={latestRefill}
        groupNames={groupNames}
        replaces={replaces}
        replacedBy={replacedBy}
        isDragging={isDragging}
        dragHandle={
          <button
            type="button"
            ref={setActivatorNodeRef}
            {...attributes}
            {...listeners}
            className="-ml-2 flex shrink-0 cursor-grab touch-none items-center px-1 text-brand-text-muted hover:text-brand-deep-blue active:cursor-grabbing"
            aria-label={`Drag to reorder ${medication.name}`}
          >
            <GripVertical size={18} aria-hidden="true" />
          </button>
        }
      />
    </div>
  );
}
