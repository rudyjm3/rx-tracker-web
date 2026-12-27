"use client";

import { inputClass } from "@/components/ui/Field";
import { HEIGHT_UNIT_OPTIONS, editHeight, switchHeightUnit, type HeightDraft, type HeightUnit } from "@/lib/height";

export function HeightField({ draft, onChange }: { draft: HeightDraft; onChange: (draft: HeightDraft) => void }) {
  const box = (key: "feet" | "inches" | "value", label: string, suffix: string) => (
    <label className="flex items-center gap-1.5">
      <input
        type="number"
        step={key === "feet" ? "1" : "0.1"}
        min="0"
        aria-label={label}
        className={`${inputClass} w-24`}
        value={draft[key]}
        onChange={(e) => onChange(editHeight(draft, { [key]: e.target.value }))}
      />
      {suffix}
    </label>
  );

  return (
    <div role="group" aria-label="Height" className="flex flex-col gap-1 text-sm text-brand-text">
      Height
      <div className="flex flex-wrap items-center gap-3">
        {draft.unit === "ft" ? (
          <>
            {box("feet", "Height, feet", "ft")}
            {box("inches", "Height, inches", "in")}
          </>
        ) : (
          box("value", draft.unit === "cm" ? "Height in centimetres" : "Height in inches", "")
        )}
        <select
          aria-label="Height unit"
          className={inputClass}
          value={draft.unit}
          onChange={(e) => onChange(switchHeightUnit(draft, e.target.value as HeightUnit))}
        >
          {HEIGHT_UNIT_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
