"use client";
import { GraphModal } from "../wellbeing/GraphModal";
import { medicationTracksMood, medicationTracksPain } from "@/lib/pain-mood";
import type { Medication } from "@/lib/types/medications";
interface MedicationTrendModalProps {
  medication: Medication;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function MedicationTrendModal({ medication, open, onOpenChange }: MedicationTrendModalProps) {
  const metric = medicationTracksPain(medication)
    ? medicationTracksMood(medication)
      ? "compare"
      : "pain"
    : "mood";
  return <GraphModal medication={medication} metric={metric} open={open} onOpenChange={onOpenChange} />;
}
