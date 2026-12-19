"use client";
import { useEffect, useRef, useState } from "react";
import { HISTORY_LIMIT, clock, dateLabel, keyOf, matches, titleFor, type Metric, type Reading } from "@/lib/wellbeing";
import type { useTrend } from "@/lib/use-wellbeing";
import type { Medication } from "@/lib/types/medications";
import { EditLevelLogDialog } from "./EditLevelLogDialog";
import { MoodTagPicker } from "./MoodTagPicker";
import { useQueryClient } from "@tanstack/react-query";

export function LevelHistoryList({
  model,
  medications,
  back,
}: {
  model: ReturnType<typeof useTrend>;
  medications: Medication[];
  back: () => void;
}) {
  const { visible, full, selection, index, expanded, toggle } = model;
  const [editing, setEditing] = useState<{ row: Reading; metric: Metric } | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const client = useQueryClient();
  function reload() {
    setEditing(null);
    model.reset();
    void client.invalidateQueries({ queryKey: ["wellbeing-trend"] });
  }
  useEffect(() => {
    if (!list.current) return;
    if (selection && index >= 0) {
      list.current.children[index]?.scrollIntoView({ block: "center", behavior: "smooth" });
    } else if (!expanded) list.current.scrollTop = 0;
  }, [selection, index, expanded]);
  return (
    <section className="rounded-card border border-brand-border bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-bold text-brand-navy">{titleFor(full.mode)} log history</h3>
        {full.rows.length > HISTORY_LIMIT && (
          <button className="font-semibold text-brand-deep-blue" onClick={toggle} aria-expanded={expanded}>
            {expanded ? "View less" : "View more"}
          </button>
        )}
      </div>
      <div className="my-2 flex justify-between text-xs text-brand-text-muted">
        <span>
          Showing {visible.length} of {full.rows.length} entries
        </span>
        <button className="font-semibold text-brand-deep-blue" onClick={back}>
          ↑ Back to chart
        </button>
      </div>
      <ol
        ref={list}
        tabIndex={0}
        aria-label="Log entries"
        className="max-h-[40dvh] divide-y divide-brand-border overflow-y-auto overscroll-contain"
      >
        {visible.map((r) => {
          const selected = matches(r, selection);
          return (
            <li
              key={keyOf(r)}
              className={
                "rounded-control border-l-4 p-3 text-sm [overflow-wrap:anywhere] " +
                (selected ? "border-l-brand-blue bg-brand-bg" : "border-l-transparent")
              }
            >
              <div className="flex flex-wrap justify-between gap-1">
                <b>
                  {dateLabel(r.date)} · {clock(r.time)}
                </b>
                {selected && <strong className="text-brand-deep-blue">Selected</strong>}
              </div>
              <div>
                {r.label} · {r.source === "dose" ? "Dose log" : "Standalone"}
              </div>
              <div className="my-1 flex flex-wrap gap-3 font-semibold">
                {r.pain != null && <span className="text-orange-800">Pain {r.pain}/10</span>}
                {r.mood != null && <span className="text-blue-800">Mood {r.mood}/10</span>}
              </div>
              {r.tags.length > 0 && <p>{r.tags.join(" · ")}</p>}
              {r.note && <p className="whitespace-pre-wrap">Comments: {r.note}</p>}
              {r.editedAt && (
                <p className="text-xs text-brand-text-muted">
                  Last edited {new Date(r.editedAt).toLocaleString()}
                </p>
              )}
              {r.source === "standalone" &&
                full.series.map(
                  ({ metric }) =>
                    r[metric] != null && (
                      <button
                        key={metric}
                        className="mr-4 py-2 font-semibold text-brand-deep-blue"
                        onClick={() => setEditing({ row: r, metric })}
                      >
                        Edit {metric}
                      </button>
                    ),
                )}
            </li>
          );
        })}
      </ol>
      {editing && (
        <EditLevelLogDialog
          metric={editing.metric}
          log={{ ...editing.row, level: editing.row[editing.metric]! }}
          medications={medications}
          renderTagPicker={
            editing.metric === "mood"
              ? (selected, onChange) => <MoodTagPicker selected={selected} onChange={onChange} />
              : undefined
          }
          onClose={() => setEditing(null)}
          onSaved={reload}
          onDeleted={reload}
        />
      )}
    </section>
  );
}
