"use client";

import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/Dialog";
import { Field, inputClass } from "@/components/ui/Field";
import { Button } from "@/components/ui/Button";
import { MedicationNameWithDose } from "@/components/ui/MedicationNameWithDose";
import { cn } from "@/lib/cn";
import { deactivateMedication } from "@/lib/medications";
import { applyAffectedLogActions, getLogsAfterDate } from "@/lib/dose-logs";
import { isFutureLocalDate, todayLocalDate } from "@/lib/effective-date";
import { AffectedDosesReview, type AffectedChoices } from "./AffectedDosesReview";
import type { Medication } from "@/lib/types/medications";

const REASONS = [
  "End of regimen",
  "Dose change",
  "Side effects",
  "Doctor's orders",
  "Other",
] as const;

interface DiscontinueModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  medication: Medication;
  // Presets, e.g. reason "Dose change" and the day before a replacement started.
  initialReason?: string;
  initialLastDay?: string;
}

export function DiscontinueModal({
  open,
  onOpenChange,
  medication,
  initialReason,
  initialLastDay,
}: DiscontinueModalProps) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState<string>(
    initialReason && (REASONS as readonly string[]).includes(initialReason) ? initialReason : REASONS[0],
  );
  const [comment, setComment] = useState("");
  const [lastDay, setLastDay] = useState(
    initialLastDay && !isFutureLocalDate(initialLastDay) ? initialLastDay : todayLocalDate(),
  );
  const [choices, setChoices] = useState<AffectedChoices>({});

  const today = todayLocalDate();
  const isPast = lastDay < today;
  const { data: affectedLogs = [], isFetching: affectedLoading } = useQuery({
    queryKey: ["affected-logs", medication.id, lastDay],
    queryFn: () => getLogsAfterDate(medication.id, lastDay),
    enabled: open && isPast,
  });
  const shownLogs = isPast ? affectedLogs : [];

  const mutation = useMutation({
    mutationFn: async () => {
      await deactivateMedication(medication.id, reason, comment, lastDay);
      // The status change is committed; if applying the review fails, keep it
      // and say so rather than pretending nothing happened.
      try {
        await applyAffectedLogActions(
          shownLogs.map((l) => ({ logId: l.id, action: choices[l.id] ?? "keep" })),
        );
        return null;
      } catch (err) {
        return err instanceof Error ? err.message : "Couldn't update those doses";
      }
    },
    onSuccess: (logError) => {
      if (logError) {
        toast.error(`${medication.name} was discontinued, but the dose changes failed: ${logError}`);
      } else {
        toast.success(`${medication.name} discontinued`);
      }
      queryClient.invalidateQueries({ queryKey: ["medications"] });
      queryClient.invalidateQueries({ queryKey: ["dose-history", medication.id] });
      queryClient.invalidateQueries({ queryKey: ["affected-logs", medication.id] });
      for (const key of ["dose-logs", "calendar-logs", "calendar-markers", "dose-log-history", "medication-status-events"]) {
        queryClient.invalidateQueries({ queryKey: [key] });
      }
      setComment("");
      setReason(REASONS[0]);
      setLastDay(todayLocalDate());
      setChoices({});
      onOpenChange(false);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Something went wrong");
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!lastDay || isFutureLocalDate(lastDay)) {
      toast.error("The last day can't be in the future");
      return;
    }
    // Wait for the review list for this date before applying anything.
    if (isPast && affectedLoading) return;
    mutation.mutate();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Discontinue — <MedicationNameWithDose medication={medication} />
          </DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          <div className="flex flex-col gap-2">
            <span className="text-sm text-brand-text">Reason</span>
            {REASONS.map((r) => (
              <label
                key={r}
                className="flex items-center gap-2 text-sm text-brand-text"
              >
                <input
                  type="radio"
                  name="discontinue-reason"
                  value={r}
                  checked={reason === r}
                  onChange={() => setReason(r)}
                />
                {r}
              </label>
            ))}
          </div>
          <Field label="Last day taking it">
            <input
              type="date"
              className={inputClass}
              value={lastDay}
              max={today}
              min={medication.start_date ?? undefined}
              onChange={(e) => {
                setLastDay(e.target.value);
                setChoices({});
              }}
              required
            />
          </Field>
          {shownLogs.length > 0 && (
            <AffectedDosesReview
              logs={shownLogs}
              choices={choices}
              onChange={setChoices}
              inventoryUnit={medication.inventory_unit}
              inventoryEnabled={medication.inventory_enabled}
            />
          )}
          <Field label="Comment (optional)">
            <textarea
              rows={3}
              className={cn(inputClass, "resize-none")}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
          </Field>
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="danger" disabled={mutation.isPending || (isPast && affectedLoading)}>
              {mutation.isPending ? "Discontinuing…" : "Discontinue Use"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
