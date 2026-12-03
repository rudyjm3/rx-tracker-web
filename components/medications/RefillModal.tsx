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
import { logRefill, adjustQuantity, setNextRefillDate } from "@/lib/inventory";
import {
  localDateString,
  suggestNextRefillDate,
  type GroupDoseOverride,
} from "@/lib/utils";
import type { Medication } from "@/lib/types/medications";

interface RefillModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  medication: Medication;
  mode: "refill" | "adjust";
  groupDoseOverrides?: GroupDoseOverride[];
  // A newer medication that replaced this one (new bottle/strength). Logging
  // a refill here would add pills to a stopped medication, so offer to log it
  // on the replacement instead.
  replacedBy?: Pick<Medication, "id" | "name" | "dose" | "dose_amount" | "dose_unit"> | null;
}

function UnitInput({
  value,
  onChange,
  placeholder,
  unit,
  required,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  unit: string;
  required?: boolean;
}) {
  return (
    <div className="flex items-center gap-2">
      <input
        type="number"
        step="any"
        min="0"
        required={required}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={inputClass + " flex-1"}
      />
      <span className="text-sm font-medium text-brand-text-muted">{unit}</span>
    </div>
  );
}

export function RefillModal({
  open,
  onOpenChange,
  medication,
  mode,
  groupDoseOverrides = [],
  replacedBy = null,
}: RefillModalProps) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const [redirectDismissed, setRedirectDismissed] = useState(false);
  const [amount, setAmount] = useState("");
  const [pillsOnHand, setPillsOnHand] = useState(
    medication.current_quantity == null ? "" : String(medication.current_quantity),
  );
  const [refillDate, setRefillDate] = useState(localDateString());
  const [note, setNote] = useState("");
  const [nextRefill, setNextRefill] = useState(medication.next_refill_date ?? "");
  // Once the user edits the next refill date themselves, stop overwriting it
  // with a fresh suggestion as the amount / refill date change.
  const [nextRefillTouched, setNextRefillTouched] = useState(false);

  function suggest(amountText: string, dateText: string) {
    const amountValue = Number(amountText);
    if (nextRefillTouched || !amountText || !Number.isFinite(amountValue) || amountValue <= 0 || !dateText) {
      return;
    }
    setNextRefill(suggestNextRefillDate(medication, amountValue, dateText, groupDoseOverrides));
  }

  const mutation = useMutation({
    mutationFn: async () => {
      if (mode === "refill") {
        await logRefill(medication.id, Number(amount) || 0, null, note, refillDate);
        // The refill is committed at this point. If only the date update
        // fails, report that without failing the whole action — retrying
        // "Log refill" would add the refill a second time.
        if ((nextRefill || null) !== (medication.next_refill_date ?? null)) {
          try {
            await setNextRefillDate(medication.id, nextRefill || null);
          } catch {
            return "date-failed" as const;
          }
        }
      } else {
        await adjustQuantity(medication.id, Number(pillsOnHand) || 0, note);
      }
    },
    onSuccess: (result) => {
      if (result === "date-failed") {
        toast.warning("Refill logged, but the next refill date couldn't be saved. Set it from Edit.");
      } else {
        toast.success(mode === "refill" ? "Refill logged" : "Quantity adjusted");
      }
      queryClient.invalidateQueries({ queryKey: ["medications"] });
      queryClient.invalidateQueries({ queryKey: ["refill-history", medication.id] });
      queryClient.invalidateQueries({ queryKey: ["latest-refills"] });
      setAmount("");
      setPillsOnHand(medication.current_quantity == null ? "" : String(medication.current_quantity));
      setRefillDate(localDateString());
      setNote("");
      setNextRefillTouched(false);
      onOpenChange(false);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Something went wrong");
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const amountValue = Number(amount);
    if (mode === "refill" && (!Number.isFinite(amountValue) || amountValue < 0)) {
      toast.error("Amount added must be zero or greater");
      return;
    }
    if (mode === "adjust") {
      const pillsOnHandValue = Number(pillsOnHand);
      if (!Number.isFinite(pillsOnHandValue) || pillsOnHandValue < 0) {
        toast.error("Quantity must be zero or greater");
        return;
      }
    }
    mutation.mutate();
  }

  const title = mode === "refill" ? "Log refill" : "Adjust quantity";
  const actionLabel = mode === "refill" ? "Log refill" : "Save adjustment";

  if (mode === "refill" && replacedBy && !redirectDismissed) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Log it on the new medication?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-brand-text">
            {medication.name} was replaced by{" "}
            <MedicationNameWithDose medication={replacedBy} />. A refill for the new strength
            belongs there; logging it here would add pills to a medication you have stopped.
          </p>
          <div className="mt-2 flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              size="compact"
              onClick={() => setRedirectDismissed(true)}
            >
              Log it here anyway
            </Button>
            <Button
              type="button"
              size="compact"
              onClick={() => {
                onOpenChange(false);
                router.push(`/medications?refill=${replacedBy.id}`);
              }}
            >
              Log on {replacedBy.name}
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
            {title} — <MedicationNameWithDose medication={medication} />
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          {mode === "refill" ? (
            <>
              <Field label="Refill date">
                <input
                  type="date"
                  required
                  value={refillDate}
                  onChange={(e) => {
                    setRefillDate(e.target.value);
                    suggest(amount, e.target.value);
                  }}
                  className={inputClass}
                />
              </Field>
              <Field label={`Amount added (${medication.inventory_unit})`}>
                <UnitInput
                  value={amount}
                  onChange={(v) => {
                    setAmount(v);
                    suggest(v, refillDate);
                  }}
                  placeholder="e.g. 30"
                  unit={medication.inventory_unit}
                  required
                />
              </Field>
              <Field label="Next refill date (optional)">
                <input
                  type="date"
                  value={nextRefill}
                  onChange={(e) => {
                    setNextRefillTouched(true);
                    setNextRefill(e.target.value);
                  }}
                  className={inputClass}
                />
              </Field>
              <p className="-mt-2 text-xs text-brand-text-muted">
                Suggested from how long your supply lasts on the current schedule.
                Edit or clear it as needed.
              </p>
              <Field label="Note (optional)">
                <input
                  type="text"
                  value={note}
                  placeholder="e.g. 30-day supply"
                  onChange={(e) => setNote(e.target.value)}
                  className={inputClass}
                />
              </Field>
            </>
          ) : (
            <>
              <p className="text-sm text-brand-text-muted">
                Current count: {medication.current_quantity ?? 0} {medication.inventory_unit}
              </p>
              <Field label={`Correct current quantity (${medication.inventory_unit})`}>
                <UnitInput
                  value={pillsOnHand}
                  onChange={setPillsOnHand}
                  unit={medication.inventory_unit}
                  required
                />
              </Field>
              <Field label="Reason (optional)">
                <input
                  type="text"
                  value={note}
                  placeholder="e.g. recount, dropped a pill"
                  onChange={(e) => setNote(e.target.value)}
                  className={inputClass}
                />
              </Field>
            </>
          )}

          <div className="mt-2 flex justify-end gap-2">
            <Button type="button" variant="ghost" size="compact" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" size="compact" disabled={mutation.isPending}>
              {mutation.isPending ? "Saving…" : actionLabel}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
