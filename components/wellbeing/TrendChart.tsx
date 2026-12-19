"use client";
import { useState } from "react";
import { colors, dateLabel, modes, scale, yTicks, type Point, type Trend, type Selection } from "@/lib/wellbeing";
import { levelColor } from "@/lib/pain-mood";
import type { MoodChartScheme } from "@/lib/app-settings";

export function TrendChart({
  chart,
  jump,
  selection,
  scheme,
}: {
  chart: Trend;
  jump: (p: Point) => void;
  selection: Selection | null;
  scheme?: MoodChartScheme;
}) {
  const [near, setNear] = useState<Point[]>([]);
  const points = chart.series.flatMap((s) => s.points);
  const label = (p: Point) =>
    modes[p.metric] +
    " " +
    p.value.toFixed(1) +
    "/10 · " +
    dateLabel(p.date) +
    (p.key ? " " + chart.rows.find((r) => r.source + ":" + r.id === p.key)?.time : "");
  function pick(p: Point) {
    const close = points.filter((q) => Math.abs(q.x - p.x) < 9 && Math.abs(q.y - p.y) < 9);
    if (close.some((q) => q.key !== p.key || q.date !== p.date)) setNear(close);
    else {
      setNear([]);
      jump(p);
    }
  }
  return (
    <div>
      <div className="flex flex-wrap gap-3 text-xs font-semibold">
        {chart.series.map(({ metric }) => (
          <span key={metric} className="flex items-center gap-1">
            <span
              className="w-6 border-t-[3px]"
              style={{ borderColor: colors[metric], borderStyle: metric === "pain" ? "solid" : "dashed" }}
            />
            {scale(metric)}
          </span>
        ))}
      </div>
      <svg className="w-full" viewBox="0 0 364 184" aria-label={chart.explanation}>
        {yTicks.map((v) => (
          <g key={v}>
            <line x1="26" x2="338" y1={14 + (10 - v) * 16} y2={14 + (10 - v) * 16} stroke="#d7e6f8" />
            <text x="4" y={18 + (10 - v) * 16} fontSize="10" fill="#526780">
              {v}
            </text>
          </g>
        ))}
        {chart.ticks.map((t) => (
          <text key={t.x} x={t.x} y="178" textAnchor="middle" fontSize="10" fill="#526780">
            {t.label}
          </text>
        ))}
        {!chart.single &&
          chart.changes.map((c, i) => (
            <line key={i} x1={c.x} x2={c.x} y1="6" y2="158" stroke="#8552b6" strokeDasharray="2 3">
              <title>{c.label}</title>
            </line>
          ))}
        {chart.series.map(
          ({ line, metric, points }) =>
            points.length > 1 && (
              <polyline
                key={metric}
                fill="none"
                stroke={colors[metric]}
                strokeWidth="2"
                strokeDasharray={metric === "mood" ? "6 4" : undefined}
                points={line}
              />
            ),
        )}
        {points.map((p, i) => (
          <g
            key={i}
            role="button"
            aria-label={label(p)}
            tabIndex={0}
            className="cursor-pointer"
            onClick={() => pick(p)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                pick(p);
              }
            }}
          >
            <title>{label(p)}</title>
            <circle
              cx={p.x}
              cy={p.y}
              r={selection?.key && selection.key === p.key ? 7 : 4.8}
              fill={chart.mode === "compare" ? colors[p.metric] : levelColor(p.metric, p.value, scheme)}
              stroke={selection?.key && selection.key === p.key ? "#102b57" : "white"}
              strokeWidth="1.5"
            />
            <circle cx={p.x} cy={p.y} r="10" fill="transparent" />
          </g>
        ))}
      </svg>
      {near.length > 0 && (
        <div className="flex max-h-36 flex-wrap gap-2 overflow-y-auto">
          {near.map((p, i) => (
            <button
              className="rounded-control bg-brand-bg p-2 text-xs"
              key={i}
              onClick={() => {
                setNear([]);
                jump(p);
              }}
            >
              {label(p)}
            </button>
          ))}
        </div>
      )}
      <p className="text-xs text-brand-text-muted">
        {chart.explanation}.{" "}
        {chart.single ? "Select a reading to see its log." : "Select a day to see its readings and logs."}
      </p>
      {chart.changes.length > 0 && (
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer font-semibold text-purple-800">
            Medication changes ({chart.changes.length})
          </summary>
          {chart.changes.map((c, i) => (
            <p key={i}>
              {dateLabel(c.date)} · {c.label}
            </p>
          ))}
        </details>
      )}
    </div>
  );
}
