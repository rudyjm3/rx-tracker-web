"use client";
import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useActiveProfile } from "@/components/layout/ActiveProfileProvider";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { getMoodChartScheme } from "@/lib/app-settings";
import { getActiveMedications, getInactiveMedications } from "@/lib/medications";
import { formatMedicationNameDose } from "@/lib/medication-label";
import type { Medication } from "@/lib/types/medications";
import { loadReadings } from "@/lib/wellbeing-data";
import { usePeriod, useTrend, type Controls } from "@/lib/use-wellbeing";
import { options, ranges, modes, dateLabel, titleFor, type Mode, type Data } from "@/lib/wellbeing";
import { LevelHistoryList } from "./LevelHistoryList";
import { TrendChart } from "./TrendChart";
import { MedicationSelector } from "./MedicationSelector";

export function GraphModal({
  initial,
  medication,
  metric,
  open,
  onOpenChange,
}: {
  initial?: Controls;
  medication: Medication;
  metric: Mode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { activeProfileId, isResolving } = useActiveProfile();
  return (
    <Dialog open={open && !isResolving && medication.profile_id === activeProfileId} onOpenChange={onOpenChange}>
      <DialogContent size="wide">
        <DialogHeader>
          <DialogTitle>{formatMedicationNameDose(medication)} · Report</DialogTitle>
        </DialogHeader>
        <TrendPanel key={medication.id} initial={initial} initialMode={metric} fixed={medication.id} />
      </DialogContent>
    </Dialog>
  );
}

export function TrendPanel({
  initialMode,
  fixed,
  initial,
  pageControls,
}: {
  initialMode: Mode;
  fixed?: string;
  initial?: Controls;
  pageControls?: Controls;
}) {
  const { activeProfileId, activeProfile, isResolving } = useActiveProfile();
  const localControls = usePeriod(initialMode, fixed, initial);
  const controls = pageControls ?? localControls;
  const { mode, setMode, range, setRange, period, custom, setCustom, filter, setFilter, today, valid } = controls;
  const meds = useQuery({
    queryKey: ["wellbeing-medications", activeProfileId],
    queryFn: async () =>
      (await Promise.all([getActiveMedications(activeProfileId), getInactiveMedications(activeProfileId)])).flat(),
    enabled: !isResolving,
  });
  const data = useQuery({
    queryKey: [
      "wellbeing-trend",
      "report",
      activeProfileId,
      period,
      meds.data?.map((m) => m.id),
      activeProfile?.display_name,
    ],
    queryFn: () => loadReadings(activeProfileId, activeProfile?.display_name, meds.data!, period),
    enabled: valid && !!meds.data && !isResolving,
  });
  const medications = meds.data ?? [];
  const selected = medications.find((m) => m.id === filter);
  const scope = selected
    ? formatMedicationNameDose(selected)
    : filter === "all"
      ? "All medications and independent readings"
      : "Independent";
  const choices = medications.filter(
    (m) =>
      m.feedback_type === "both" ||
      m.feedback_type === "pain" ||
      m.feedback_type === "mood" ||
      data.data?.rows.some((r) => r.medicationId === m.id) ||
      m.id === filter,
  );
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <h2 className="text-lg font-bold text-brand-navy">Pain &amp; Mood Trends</h2>
      <div className="flex flex-wrap gap-2">
        {(Object.keys(modes) as Mode[]).map((m) => (
          <Button
            key={m}
            variant={m === mode ? "primary" : "secondary"}
            aria-pressed={m === mode}
            onClick={() => setMode(m)}
          >
            {modes[m]}
          </Button>
        ))}
      </div>
      {!fixed && <MedicationSelector selectedId={filter} medications={choices} onSelect={setFilter} />}
      <div className="flex flex-wrap gap-2">
        {ranges.map((r) => (
          <Button
            size="compact"
            key={r}
            variant={r === range ? "primary" : "secondary"}
            aria-pressed={r === range}
            onClick={() => setRange(r)}
          >
            {r}
          </Button>
        ))}
      </div>
      {range === "Custom" && (
        <div className="flex flex-wrap gap-3">
          {(["start", "end"] as const).map((k) => (
            <label key={k} className="text-sm">
              {k === "start" ? "From" : "To"}
              <input
                type="date"
                className="block rounded-control border border-brand-border p-2"
                value={custom[k]}
                max={today}
                onChange={(e) => setCustom({ ...custom, [k]: e.target.value })}
              />
            </label>
          ))}
        </div>
      )}
      {!valid ? (
        <p>Choose a valid date range ending today or earlier.</p>
      ) : data.isError || meds.isError ? (
        <p role="alert">
          Could not load readings.{" "}
          <button onClick={() => (meds.isError ? meds.refetch() : data.refetch())}>Retry</button>
        </p>
      ) : !data.data || isResolving ? (
        <p>Loading readings…</p>
      ) : (
        <Results
          key={controls.resetKey}
          controls={controls}
          data={data.data}
          medications={medications}
          scope={scope}
          reportOpen={!!fixed}
        />
      )}
    </div>
  );
}

function Results({
  controls,
  data,
  medications,
  scope,
  reportOpen,
}: {
  controls: Controls;
  data: Data;
  medications: Medication[];
  scope: string;
  reportOpen: boolean;
}) {
  const scheme = useQuery({ queryKey: ["app-settings", "mood_chart_scheme"], queryFn: getMoodChartScheme });
  const chartRef = useRef<HTMLElement>(null);
  const model = useTrend(data, controls, scope);
  const { full, chart, report, selection, oneDay, setOneDay } = model;
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function output(action: "print" | "download" | "share") {
    setBusy(true);
    setError("");
    try {
      const { saveReport } = await import("./WellbeingPdf");
      await saveReport(report, action);
    } catch (e) {
      if (!(e instanceof Error && e.name === "AbortError"))
        setError("Could not open the report. Try Download PDF.");
    } finally {
      setBusy(false);
    }
  }
  const showDay = !!selection && !full.single;
  return (
    <>
      <section
        ref={chartRef}
        className="scroll-mt-20 rounded-card border border-brand-border bg-white p-4 shadow-card"
      >
        <div className="mb-3 flex flex-wrap justify-between gap-2 text-sm font-bold text-brand-navy">
          <span>
            {dateLabel(chart.start)}
            {!chart.single && " – " + dateLabel(chart.end)}
          </span>
          {showDay && (
            <button className="text-brand-deep-blue" onClick={model.reset}>
              ← Back to trend
            </button>
          )}
        </div>
        {full.rows.length ? (
          <>
            <TrendChart
              key={chart.start + chart.end}
              chart={chart}
              selection={selection}
              scheme={scheme.data}
              jump={model.jump}
            />
            <div className="mt-3 grid gap-2">
              {chart.series.map((s) => (
                <div
                  className="rounded-control bg-brand-bg p-3 text-sm font-semibold text-brand-navy"
                  key={s.metric}
                >
                  {s.stat}
                </div>
              ))}
            </div>
            {chart.insights && <p className="mt-3 text-sm text-brand-text-muted">{chart.insights}</p>}
          </>
        ) : (
          <p>No readings for this selection.</p>
        )}
      </section>
      {full.rows.length > 0 && (
        <LevelHistoryList
          model={model}
          medications={medications}
          back={() => chartRef.current?.scrollIntoView({ behavior: "smooth" })}
        />
      )}
      <details open={reportOpen || undefined} className="rounded-card border border-brand-border bg-white p-4">
        <summary className="cursor-pointer font-bold text-brand-deep-blue">
          {titleFor(full.mode)} report · Print or save
        </summary>
        <div className="mt-4 grid gap-3 text-sm">
          {showDay && (
            <div className="flex flex-wrap gap-2">
              {[false, true].map((day) => (
                <Button
                  key={String(day)}
                  variant={oneDay === day ? "primary" : "secondary"}
                  size="compact"
                  onClick={() => setOneDay(day)}
                >
                  {day ? "Selected day" : "Entire period"}
                </Button>
              ))}
            </div>
          )}
          <p>
            {report.trend.patient} · {report.scope}
            <br />
            {dateLabel(report.trend.start)} – {dateLabel(report.trend.end)} · {report.trend.rows.length} entries
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            {model.choices.map((k) => (
              <label key={k} className="flex items-center gap-2">
                <input type="checkbox" checked={report.options[k]} onChange={() => model.toggleOption(k)} />
                {options[k]}
              </label>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            {(["print", "download", "share"] as const).map((a) => (
              <Button
                key={a}
                disabled={busy || !model.printable}
                variant={a === "download" ? "primary" : "secondary"}
                onClick={() => output(a)}
              >
                {a === "print" ? "Print" : a === "download" ? "Download PDF" : "Share PDF"}
              </Button>
            ))}
          </div>
          {busy && <span>Preparing PDF…</span>}
          {error && <p role="alert">{error}</p>}
        </div>
      </details>
    </>
  );
}
