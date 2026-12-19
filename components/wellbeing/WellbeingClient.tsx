"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useActiveProfile } from "@/components/layout/ActiveProfileProvider";
import { Button } from "@/components/ui/Button";
import { MedicationNameWithDose } from "@/components/ui/MedicationNameWithDose";

import { getActiveMedications } from "@/lib/medications";
import type { Medication } from "@/lib/types/medications";
import { createStandaloneLog, medicationTracksMetric, type WellbeingMetric } from "@/lib/pain-mood";

import { usePeriod } from "@/lib/use-wellbeing";
import { GraphModal, TrendPanel } from "./GraphModal";
import { LogLevelModal, type LogLevelSubmitInput } from "./LogLevelModal";
interface WellbeingClientProps {
  metric: WellbeingMetric;
  title: string;
  renderTagPicker?: (selected: string[], onChange: (tags: string[]) => void) => ReactNode;
}

// Pain Tracking and Mood & Wellbeing (build step 6) are otherwise
// identical pages in the reference app — same log modal, medication
// selector, trend chart, and history list, differing only in the metric
// and mood's extra tag picker. Factored into one metric-agnostic
// orchestrator here rather than duplicating it, with PainTrackingClient/
// MoodWellbeingClient as thin per-page wrappers.
export function WellbeingClient(props: WellbeingClientProps) {
  const { activeProfileId } = useActiveProfile();
  return <ProfileWellbeing key={activeProfileId ?? "owner"} {...props} />;
}

function ProfileWellbeing({ metric, title, renderTagPicker }: WellbeingClientProps) {
  const controls = usePeriod(metric);
  const queryClient = useQueryClient();
  const { activeProfileId, isResolving } = useActiveProfile();
  const [target, setTarget] = useState<Medication | null>(null);
  const medicationsQuery = useQuery({
    queryKey: ["medications", "active", activeProfileId],
    queryFn: () => getActiveMedications(activeProfileId),
    enabled: !isResolving,
  });

  const trackedMedications = useMemo(
    () => (medicationsQuery.data ?? []).filter((med) => medicationTracksMetric(metric, med)),
    [medicationsQuery.data, metric],
  );

  const logMutation = useMutation({
    mutationFn: (input: LogLevelSubmitInput) =>
      createStandaloneLog({
        medicationId: input.medicationId,
        logType: metric,
        painLevel: metric === "pain" ? input.level : null,
        moodLevel: metric === "mood" ? input.level : null,
        note: input.note,
        tags: input.tags.join(","),
        loggedAt: input.loggedAt,
        profileId: activeProfileId,
      }),
    onSuccess: () => {
      toast.success(`${metric === "pain" ? "Pain" : "Mood"} level logged`);
      queryClient.invalidateQueries({ queryKey: ["wellbeing-trend"] });
      queryClient.invalidateQueries({ queryKey: ["wellbeing-history", metric] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Couldn't save log");
    },
  });

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-bold text-brand-navy">{title}</h1>

      {trackedMedications.length === 0 && (
        <p className="text-sm text-brand-text-muted">
          No medications are currently tracking {metric}. You can still log {metric} independently below, or enable{" "}
          {metric} tracking on a medication.
        </p>
      )}

      <LogLevelModal
        metric={metric}
        medications={trackedMedications}
        onSubmit={(input) => logMutation.mutate(input)}
        renderTagPicker={renderTagPicker}
      />

      {trackedMedications.length > 0 && (
        <div>
          <h2 className="mb-3 text-lg font-bold text-brand-navy">Tracked medications</h2>
          <ul className="flex flex-col gap-2">
            {trackedMedications.map((med) => (
              <li
                key={med.id}
                className="flex items-center justify-between gap-3 rounded-card border border-brand-border bg-brand-card p-3"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium text-brand-text">
                    <MedicationNameWithDose medication={med} />
                  </p>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  className="shrink-0"
                  onClick={() => setTarget(med)}
                >
                  View {metric} report
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {!isResolving && (
        <TrendPanel pageControls={controls} key={activeProfileId ?? "owner"} initialMode={metric} />
      )}
      {target && trackedMedications.some((m) => m.id === target.id) && (
        <GraphModal
          initial={controls}
          medication={target}
          metric={metric}
          open
          onOpenChange={(open) => {
            if (!open) setTarget(null);
          }}
        />
      )}
    </div>
  );
}
