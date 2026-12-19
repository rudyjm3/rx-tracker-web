"use client";

import { cn } from "@/lib/cn";
import { MedicationNameWithDose } from "@/components/ui/MedicationNameWithDose";
import type { Medication } from "@/lib/types/medications";

interface MedicationSelectorProps {
  medications: Medication[];
  selectedId: string;
  onSelect: (id: string) => void;
}

export function MedicationSelector({ medications, selectedId, onSelect }: MedicationSelectorProps) {
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Select medication to view">
      <button
        type="button"
        aria-pressed={selectedId === "all"}
        onClick={() => onSelect("all")}
        className={cn(
          "rounded-control border px-3 py-2 text-sm font-medium",
          selectedId === "all"
            ? "border-transparent bg-gradient-brand text-white"
            : "border-brand-border bg-white text-brand-text hover:bg-brand-bg",
        )}
      >
        All
      </button>
      <button
        aria-pressed={selectedId === "independent"}
        type="button"
        onClick={() => onSelect("independent")}
        className={cn(
          "rounded-control border px-3 py-2 text-sm font-medium transition",
          selectedId === "independent"
            ? "border-transparent bg-gradient-brand text-white"
            : "border-brand-border bg-white text-brand-text hover:bg-brand-bg",
        )}
      >
        Independent
        <span className="block text-xs font-normal opacity-80">No medication</span>
      </button>
      {medications.map((med) => (
        <button
          key={med.id}
          aria-pressed={selectedId === med.id}
          type="button"
          onClick={() => onSelect(med.id)}
          className={cn(
            "rounded-control border px-3 py-2 text-sm font-medium transition",
            selectedId === med.id
              ? "border-transparent bg-gradient-brand text-white"
              : "border-brand-border bg-white text-brand-text hover:bg-brand-bg",
          )}
        >
          <MedicationNameWithDose
            medication={med}
            doseClassName={selectedId === med.id ? "text-[0.875em] font-bold text-inherit" : undefined}
          />
        </button>
      ))}
    </div>
  );
}
