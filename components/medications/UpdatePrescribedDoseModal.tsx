"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { Field, inputClass } from "@/components/ui/Field";
import { MedicationNameWithDose } from "@/components/ui/MedicationNameWithDose";
import { updatePrescribedDose } from "@/lib/medications";
import { isNonSplittableForm } from "@/components/medications/wizard/dose-forms";
import { isFutureLocalDate, todayLocalDate } from "@/lib/effective-date";
import type { Medication } from "@/lib/types/medications";

const doseUnits = ["mg", "mcg", "g", "mL", "tsp", "tbsp", "oz", "IU", "units", "drops", "puffs", "patches"];

function formatDoseAmount(value: number | string | null | undefined): string {
  if (value == null || value === "") return "";
  const amount = Number(value);
  return Number.isFinite(amount) ? String(amount) : "";
}

interface UpdatePrescribedDoseModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  medication: Medication;
}

export function UpdatePrescribedDoseModal({
  open,
  onOpenChange,
  medication,
}: UpdatePrescribedDoseModalProps) {
  const queryClient = useQueryClient();
  const router = useRouter();
  // Set once a different strength has been entered on a splittable form:
  // asks whether this is a new bottle/strength or the same pills.
  const [askingBottle, setAskingBottle] = useState(false);
  const [amount, setAmount] = useState(formatDoseAmount(medication.dose_amount));
  const [unit, setUnit] = useState(medication.dose_unit || "mg");
  const [reason, setReason] = useState("");
  const [startsOn, setStartsOn] = useState(todayLocalDate());

  const mutation = useMutation({
    mutationFn: () =>
      updatePrescribedDose(
        medication.id,
        amount.trim() === "" ? null : Number(amount),
        unit,
        reason.trim(),
        startsOn,
      ),
    onSuccess: async (didUpdate) => {
      toast.success(didUpdate ? "Prescribed dose updated" : "No dose change to save");
      if (didUpdate) {
        await queryClient.invalidateQueries({ queryKey: ["medications"] });
        await queryClient.invalidateQueries({ queryKey: ["medication", medication.id], exact: true });
        await queryClient.invalidateQueries({ queryKey: ["dose-history", medication.id] });
      }
      onOpenChange(false);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Couldn't update prescribed dose");
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const amountValue = Number(amount);
    if (!amount.trim() || !Number.isFinite(amountValue) || amountValue <= 0) {
      toast.error("New dose amount must be greater than zero");
      return;
    }
    if (!startsOn || isFutureLocalDate(startsOn)) {
      toast.error("The start date can't be in the future");
      return;
    }
    // A different strength may be a new bottle. Capsules and patches can't be
    // split, so they go straight to a new medication; other forms ask first.
    const strengthChanged =
      amountValue !== Number(medication.dose_amount ?? NaN) ||
      unit.trim() !== (medication.dose_unit ?? "").trim();
    if (strengthChanged && isNonSplittableForm(medication.dose_form)) {
      startNewMedication(amountValue);
      return;
    }
    if (strengthChanged && !askingBottle) {
      setAskingBottle(true);
      return;
    }
    mutation.mutate();
  }

  function startNewMedication(amountValue: number) {
    onOpenChange(false);
    const params = new URLSearchParams({
      replaces: medication.id,
      doseAmount: String(amountValue),
      doseUnit: unit.trim(),
      startDate: startsOn,
    });
    router.push(`/medications/new?${params.toString()}`);
  }

  if (askingBottle) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New bottle or same pills?</DialogTitle>
            <p className="text-sm text-brand-text-muted">
              {medication.name} is changing to {amount} {unit}.
            </p>
          </DialogHeader>
          <p className="text-sm text-brand-text">
            A new bottle or strength starts as a new medication, pre-filled from this one, so its
            refills and count stay separate. Same pills keeps this record and saves the dose change.
          </p>
          <div className="mt-2 flex flex-wrap justify-end gap-2">
            <Button type="button" variant="ghost" size="compact" onClick={() => setAskingBottle(false)}>
              Back
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="compact"
              disabled={mutation.isPending}
              onClick={() => mutation.mutate()}
            >
              {mutation.isPending ? "Saving…" : "Same pills"}
            </Button>
            <Button type="button" size="compact" onClick={() => startNewMedication(Number(amount))}>
              New bottle or strength
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Update prescribed dose — <MedicationNameWithDose medication={medication} />
          </DialogTitle>
          <p className="text-sm text-brand-text-muted">
            Current dose: {formatDoseAmount(medication.dose_amount)} {medication.dose_unit}
          </p>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          <Field label="New dose amount">
            <div className="grid grid-cols-[1fr_8rem] gap-2">
              <input
                type="number"
                step="any"
                min="0"
                required
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className={inputClass}
              />
              <select
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
                className={inputClass}
              >
                {doseUnits.map((doseUnit) => (
                  <option key={doseUnit} value={doseUnit}>
                    {doseUnit}
                  </option>
                ))}
              </select>
            </div>
          </Field>

          <Field label="Starts on">
            <input
              type="date"
              className={inputClass}
              value={startsOn}
              max={todayLocalDate()}
              onChange={(e) => setStartsOn(e.target.value)}
              required
            />
          </Field>

          <Field label="Reason (optional)">
            <textarea
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Doctor increased dose at last visit"
              className={inputClass + " resize-none"}
            />
          </Field>

          <div className="mt-2 flex justify-end gap-2">
            <Button type="button" variant="ghost" size="compact" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" size="compact" disabled={mutation.isPending}>
              {mutation.isPending ? "Saving…" : "Save dose change"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
