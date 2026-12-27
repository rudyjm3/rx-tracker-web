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
import type { AllergyType } from "@/lib/types/profile";
import { ALLERGY_LIST_TITLE } from "@/lib/allergies";
import { savePendingReaction, type PendingReaction } from "@/lib/pending-reactions";
import { useReactionForm } from "@/components/profile/ReactionFormProvider";

const REASONS = [
  "End of regimen",
  "Dose change",
  "Side effects",
  "Adverse reaction",
  "Allergic",
  "Doctor's orders",
  "Other",
] as const;

// Reasons that offer to record the medication on the allergy/reaction list,
// and the entry type each one preselects.
const REACTION_TYPES: Partial<Record<string, AllergyType>> = {
  "Side effects": "side_effect",
  "Adverse reaction": "adverse_reaction",
  Allergic: "allergy",
};

const ADD_CHOICES = [
  { value: "yes", label: "Yes" },
  { value: "no", label: "No" },
  { value: "later", label: "Do it later" },
] as const;

type AddChoice = (typeof ADD_CHOICES)[number]["value"];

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
  const { openReactionForm } = useReactionForm();
  const [addChoice, setAddChoice] = useState<AddChoice | null>(null);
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

  const reactionType = REACTION_TYPES[reason];

  const mutation = useMutation({
    mutationFn: async () => {
      await deactivateMedication(medication.id, reason, comment, lastDay);
      // "Yes" is saved as a reminder too, so closing the form (or losing the
      // page) doesn't lose it; saving the entry clears it.
      let pending: PendingReaction | null = null;
      let reminderFailed = false;
      if (reactionType && (addChoice === "yes" || addChoice === "later")) {
        pending = {
          medicationId: medication.id,
          medicationName: medication.name,
          profileId: medication.profile_id,
          allergyType: reactionType,
        };
        try {
          await savePendingReaction(pending);
        } catch {
          reminderFailed = true;
        }
      }
      // The status change is committed; if applying the review fails, keep it
      // and say so rather than pretending nothing happened.
      try {
        await applyAffectedLogActions(
          shownLogs.map((l) => ({ logId: l.id, action: choices[l.id] ?? "keep" })),
        );
        return { logError: null, pending, reminderFailed };
      } catch (err) {
        const logError = err instanceof Error ? err.message : "Couldn't update those doses";
        return { logError, pending, reminderFailed };
      }
    },
    onSuccess: ({ logError, pending, reminderFailed }) => {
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
      queryClient.invalidateQueries({ queryKey: ["pending-reactions"] });
      if (reminderFailed && addChoice === "later") {
        toast.error(`Couldn't save the reminder. Add ${medication.name} from your profile instead.`);
      }
      if (pending && addChoice === "yes") openReactionForm(pending);
      setAddChoice(null);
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
    if (reactionType && !addChoice) {
      toast.error(`Choose whether to add this to your ${ALLERGY_LIST_TITLE} list`);
      return;
    }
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
          {reactionType && (
            <fieldset className="flex flex-col gap-2 rounded-card border border-brand-border bg-brand-bg p-3">
              <legend className="sr-only">Add to {ALLERGY_LIST_TITLE}</legend>
              <span aria-hidden="true" className="text-sm font-semibold text-brand-navy">
                Add this to your “{ALLERGY_LIST_TITLE}” list?
              </span>
              <div className="flex flex-wrap gap-4">
                {ADD_CHOICES.map((c) => (
                  <label key={c.value} className="flex items-center gap-2 text-sm text-brand-text">
                    <input
                      type="radio"
                      name="add-to-reactions"
                      value={c.value}
                      checked={addChoice === c.value}
                      onChange={() => setAddChoice(c.value)}
                    />
                    {c.label}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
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
