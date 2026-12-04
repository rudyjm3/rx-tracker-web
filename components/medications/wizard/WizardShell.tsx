"use client";

import { FormProvider, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useActiveProfile } from "@/components/layout/ActiveProfileProvider";
import { Button } from "@/components/ui/Button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/Dialog";
import {
  createMedication,
  getGroupMembers,
  getGroups,
  getMedication,
  linkReplacement,
  setMedicationGroup,
  updateMedication,
} from "@/lib/medications";
import { deleteDraft, getDraft, saveDraft } from "@/lib/drafts";
import { dayBeforeLocalDate } from "@/lib/effective-date";
import { localDateString } from "@/lib/utils";
import {
  defaultFormValues,
  medicationFormSchema,
  STEP_FIELDS,
  STEP_LABELS,
  type MedicationFormValues,
} from "./schema";
import { medicationToFormValues, toMedicationInput, toScheduleTimes } from "./mappers";
import { StepIdentity } from "./StepIdentity";
import { StepSchedule } from "./StepSchedule";
import { StepInventory } from "./StepInventory";
import { StepFeedback } from "./StepFeedback";
import { WizardStepper } from "./WizardStepper";

interface WizardShellProps {
  mode: "create" | "edit";
  medicationId?: string;
  draftId?: string;
  /**
   * Create mode: start pre-filled from the medication this one replaces (a
   * new bottle or strength), with the new strength.
   */
  replaces?: { id: string; doseAmount?: string; doseUnit?: string; startDate?: string };
}

export function WizardShell({ mode, medicationId, draftId, replaces }: WizardShellProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { activeProfileId, isResolving } = useActiveProfile();
  // Profile the wizard was opened under. If the user switches profiles
  // mid-wizard we bail out rather than save under the wrong profile.
  const startProfileRef = useRef<{ id: string | null } | null>(null);
  if (!isResolving && startProfileRef.current === null) {
    startProfileRef.current = { id: activeProfileId };
  }
  // The autosave subscription holds the first render's closures, so
  // doSaveDraft reads the live profile through this ref.
  const activeProfileIdRef = useRef(activeProfileId);
  activeProfileIdRef.current = activeProfileId;
  const [step, setStep] = useState(1);
  const [furthestStep, setFurthestStep] = useState(1);
  const [submitting, setSubmitting] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
  const hasHydrated = useRef(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentDraftIdRef = useRef<string | undefined>(draftId);
  const draftCreatePromiseRef = useRef<Promise<string> | null>(null);
  const stepRef = useRef(1);
  const furthestStepRef = useRef(1);

  const form = useForm<MedicationFormValues>({
    resolver: zodResolver(medicationFormSchema),
    defaultValues: defaultFormValues,
  });

  const editQuery = useQuery({
    queryKey: ["medication", medicationId],
    queryFn: () => getMedication(medicationId as string),
    enabled: mode === "edit" && Boolean(medicationId),
  });

  const draftQuery = useQuery({
    queryKey: ["medication-draft", draftId],
    queryFn: () => getDraft<MedicationFormValues>(draftId as string),
    enabled: mode === "create" && Boolean(draftId),
  });

  // The medication this one replaces: from the link that opened the wizard,
  // or, when resuming a saved draft, from the id stored with the draft.
  const draftReplacesId =
    (draftQuery.data?.formData as { replacesMedicationId?: string } | undefined)
      ?.replacesMedicationId ?? null;
  const replacesId = replaces?.id ?? draftReplacesId;
  const replacesIdRef = useRef(replacesId);
  replacesIdRef.current = replacesId;
  // Fetched to pre-fill a fresh replacement, and for a resumed draft to know
  // whether the old medication is still active when offering to end it.
  const replacedQuery = useQuery({
    queryKey: ["medication", replacesId],
    queryFn: () => getMedication(replacesId as string),
    enabled: mode === "create" && Boolean(replacesId),
  });

  // Shares the same cache entries as MedicationsListClient/GroupModal so
  // switching to this page doesn't force a second round trip — the
  // Schedule step's group selector needs the group list, and edit mode
  // additionally needs group-members to find the medication's current
  // group (medications don't carry their own group id).
  const groupsQuery = useQuery({
    queryKey: ["groups", activeProfileId],
    queryFn: () => getGroups(activeProfileId),
  });
  const groupMembersQuery = useQuery({
    queryKey: ["group-members"],
    queryFn: getGroupMembers,
    enabled: mode === "edit" || (mode === "create" && Boolean(replaces?.id)),
  });
  const groups = groupsQuery.data ?? [];

  useEffect(() => {
    if (hasHydrated.current) return;
    if (mode === "edit" && editQuery.data) {
      if (groupMembersQuery.data === undefined) return;
      const membership = groupMembersQuery.data.find(
        (m) => m.medication_id === medicationId,
      );
      form.reset({
        ...medicationToFormValues(editQuery.data),
        groupId: membership?.group_id ?? "",
      });
      // The saved medication already passed validation, so every step is
      // reachable straight away.
      furthestStepRef.current = STEP_LABELS.length;
      setFurthestStep(STEP_LABELS.length);
      hasHydrated.current = true;
    }
    if (mode === "create" && !draftId && replaces && replacedQuery.data) {
      if (groupMembersQuery.data === undefined) return;
      const membership = groupMembersQuery.data.find(
        (m) => m.medication_id === replaces.id,
      );
      // Everything carries over except what belongs to the old bottle: the
      // new strength replaces the old, the DailyMed match was for the old
      // strength, and the dates, starting quantity and refill date start blank.
      form.reset({
        ...medicationToFormValues(replacedQuery.data),
        doseAmount:
          replaces.doseAmount ??
          (replacedQuery.data.dose_amount != null ? String(replacedQuery.data.dose_amount) : ""),
        doseUnit: replaces.doseUnit ?? replacedQuery.data.dose_unit ?? "",
        dailymedSetId: "",
        startDate: replaces.startDate ?? "",
        endDate: "",
        startingQuantity: "",
        nextRefillDate: "",
        groupId: membership?.group_id ?? "",
      });
      furthestStepRef.current = STEP_LABELS.length;
      setFurthestStep(STEP_LABELS.length);
      hasHydrated.current = true;
    }
    if (mode === "create" && draftQuery.data) {
      form.reset(draftQuery.data.formData);
      stepRef.current = draftQuery.data.currentStep;
      furthestStepRef.current = draftQuery.data.furthestStep;
      setStep(draftQuery.data.currentStep);
      setFurthestStep(draftQuery.data.furthestStep);
      hasHydrated.current = true;
    }
  }, [
    mode,
    editQuery.data,
    draftQuery.data,
    replacedQuery.data,
    groupMembersQuery.data,
    medicationId,
    draftId,
    replaces,
    form,
  ]);

  useEffect(() => {
    const start = startProfileRef.current;
    if (!start || start.id === activeProfileId) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    toast.info("Profile changed — medication form closed");
    router.replace("/medications");
  }, [activeProfileId, router]);

  async function doSaveDraft(stepToSave: number): Promise<void> {
    const existingDraftId = currentDraftIdRef.current;

    if (!existingDraftId && draftCreatePromiseRef.current) {
      const id = await draftCreatePromiseRef.current;
      currentDraftIdRef.current = id;
    }

    const currentProfileId = activeProfileIdRef.current;
    if (!startProfileRef.current || startProfileRef.current.id !== currentProfileId) return;

    const draftIdToSave = currentDraftIdRef.current;
    const savePromise = saveDraft({
      id: draftIdToSave,
      // A replacement's link is kept with the draft so resuming it later still
      // records the link and offers to end the old medication.
      formData: {
        ...form.getValues(),
        ...(replacesIdRef.current ? { replacesMedicationId: replacesIdRef.current } : {}),
      },
      currentStep: stepToSave,
      furthestStep: Math.max(furthestStepRef.current, stepToSave),
      profileId: currentProfileId,
    });

    if (!draftIdToSave) {
      draftCreatePromiseRef.current = savePromise;
    }

    try {
      const id = await savePromise;
      currentDraftIdRef.current = id;
    } finally {
      if (!draftIdToSave) {
        draftCreatePromiseRef.current = null;
      }
    }
  }

  async function persistDraft(explicitStep?: number) {
    if (mode !== "create") return;
    try {
      await doSaveDraft(explicitStep ?? stepRef.current);
    } catch {
      // Best-effort autosave — not worth interrupting the user over a
      // transient failure; the guaranteed save on step change will retry.
    }
  }

  async function handleSaveDraft() {
    if (mode !== "create") return;
    setSavingDraft(true);
    try {
      await doSaveDraft(stepRef.current);
      toast.success("Draft saved");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't save draft");
    } finally {
      setSavingDraft(false);
    }
  }

  async function handleDiscard() {
    setDiscarding(true);
    try {
      if (mode === "create" && currentDraftIdRef.current) {
        await deleteDraft(currentDraftIdRef.current);
      }
      router.push("/medications");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setDiscarding(false);
      setShowDiscardConfirm(false);
    }
  }

  useEffect(() => {
    if (mode !== "create") return;
    const subscription = form.watch(() => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        void persistDraft();
      }, 1500);
    });
    return () => {
      subscription.unsubscribe();
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  async function handleNext() {
    const valid = await form.trigger(STEP_FIELDS[step]);
    if (!valid) return;
    const nextStep = Math.min(step + 1, STEP_LABELS.length);
    const nextFurthestStep = Math.max(furthestStepRef.current, nextStep);
    stepRef.current = nextStep;
    furthestStepRef.current = nextFurthestStep;
    setStep(nextStep);
    setFurthestStep(nextFurthestStep);
    await persistDraft(nextStep);
  }

  // Secondary navigation via the stepper. Going back is always allowed;
  // going forward only to a step already reached, and only if the step
  // being left is valid.
  async function handleStepSelect(target: number) {
    if (target === step) return;
    if (target > step) {
      if (target > furthestStepRef.current) return;
      const valid = await form.trigger(STEP_FIELDS[step]);
      if (!valid) return;
    }
    stepRef.current = target;
    setStep(target);
    await persistDraft(target);
  }

  function handleBack() {
    setStep((s) => {
      const previousStep = Math.max(1, s - 1);
      stepRef.current = previousStep;
      return previousStep;
    });
  }

  async function onSubmit(values: MedicationFormValues) {
    if (startProfileRef.current && startProfileRef.current.id !== activeProfileId) return;
    setSubmitting(true);
    let endOldHref: string | null = null;
    try {
      const input = toMedicationInput(values);
      const scheduleTimes = toScheduleTimes(values);

      if (mode === "create") {
        const created = await createMedication(
          { ...input, profile_id: activeProfileId },
          scheduleTimes,
        );
        await setMedicationGroup(created.id, values.groupId || null);
        if (currentDraftIdRef.current) await deleteDraft(currentDraftIdRef.current);
        toast.success("Medication added");
        if (replacesIdRef.current) {
          const replacedId = replacesIdRef.current;
          // Record the link. The new medication is already saved, so a
          // failure here is reported without blocking.
          try {
            await linkReplacement(created.id, replacedId);
          } catch (err) {
            toast.error(
              `Saved, but the link to the old medication wasn't recorded: ${
                err instanceof Error ? err.message : "unknown error"
              }`,
            );
          }
          // Offer to end the old record: its last day defaults to the day
          // before the new one starts.
          if (replacedQuery.data?.active) {
            endOldHref = `/medications?endOld=${replacedId}&lastDay=${dayBeforeLocalDate(
              created.start_date ?? localDateString(),
            )}`;
          }
        }
      } else {
        // Preserve the medication's existing profile assignment —
        // editing doesn't move a medication between profiles, and
        // updateMedication writes profile_id unconditionally on every
        // save, so omitting it here would silently null it out.
        await updateMedication(
          medicationId as string,
          { ...input, profile_id: editQuery.data?.profile_id ?? null },
          scheduleTimes,
        );
        await setMedicationGroup(medicationId as string, values.groupId || null);
        await queryClient.invalidateQueries({
          queryKey: ["medication", medicationId],
          exact: true,
        });
        await queryClient.invalidateQueries({ queryKey: ["group-members"] });
        toast.success("Medication updated");
      }

      queryClient.invalidateQueries({ queryKey: ["group-members"] });
      queryClient.invalidateQueries({ queryKey: ["medications"] });
      router.push(endOldHref ?? "/medications");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setSubmitting(false);
    }
  }

  const isLoading =
    (mode === "edit" && editQuery.isLoading) ||
    (mode === "create" && Boolean(draftId) && draftQuery.isLoading) ||
    (mode === "create" && !draftId && Boolean(replacesId) && replacedQuery.isLoading);

  if (isLoading) {
    return <p className="text-brand-text-muted">Loading…</p>;
  }

  const isLastStep = step === STEP_LABELS.length;

  function renderStep() {
    switch (step) {
      case 1:
        return <StepIdentity />;
      case 2:
        return <StepInventory />;
      case 3:
        return <StepSchedule groups={groups} />;
      case 4:
        return <StepFeedback />;
      default:
        return null;
    }
  }

  // The primary button always stays type="button" and is always the same
  // DOM node across steps — it never swaps to type="submit". A step
  // change re-renders this button with a new label/behavior at the same
  // screen position; if it *did* swap types, a click landing right on
  // that transition (mousedown on "Next", mouseup on the newly-rendered
  // "Add medication" submit button) could fire an accidental early
  // submit. Routing both actions through one handler avoids that.
  async function handlePrimaryAction() {
    if (isLastStep) {
      await form.handleSubmit(onSubmit)();
    } else {
      await handleNext();
    }
  }

  return (
    <FormProvider {...form}>
      <WizardStepper
        labels={STEP_LABELS}
        step={step}
        furthestStep={furthestStep}
        onSelect={handleStepSelect}
      />

      <div className="rounded-card border border-brand-border bg-brand-card p-6 shadow-card">
        {renderStep()}

        <div className="mt-8 flex flex-wrap items-center justify-between gap-2">
          <div className="flex gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => setShowDiscardConfirm(true)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={handleBack}
              disabled={step === 1}
            >
              Back
            </Button>
          </div>
          <div className="flex gap-2">
            {mode === "create" && (
              <Button
                type="button"
                variant="secondary"
                onClick={handleSaveDraft}
                disabled={savingDraft}
              >
                {savingDraft ? "Saving…" : "Save draft"}
              </Button>
            )}
            <Button type="button" onClick={handlePrimaryAction} disabled={submitting}>
              {isLastStep
                ? submitting
                  ? "Saving…"
                  : mode === "create"
                    ? "Add medication"
                    : "Save changes"
                : "Next"}
            </Button>
          </div>
        </div>
      </div>

      <Dialog open={showDiscardConfirm} onOpenChange={setShowDiscardConfirm}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Discard this medication?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-brand-text-muted">
            {mode === "create"
              ? "Your progress on this medication won't be saved."
              : "Your changes won't be saved."}
          </p>
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setShowDiscardConfirm(false)}
            >
              Keep editing
            </Button>
            <Button
              type="button"
              variant="danger"
              onClick={handleDiscard}
              disabled={discarding}
            >
              {discarding ? "Discarding…" : "Discard"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </FormProvider>
  );
}
