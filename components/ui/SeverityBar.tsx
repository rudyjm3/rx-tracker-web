import { SEVERITY_SEGMENT_COLORS } from "@/lib/allergies";
import { cn } from "@/lib/cn";

// Four-segment allergy severity meter: green → yellow → orange → red.
// Segments up to `level` (0-4) are colored, the rest stay muted.

export function SeverityBar({ level, className }: { level: number; className?: string }) {
  return (
    <span aria-hidden="true" className={cn("flex gap-1", className)}>
      {SEVERITY_SEGMENT_COLORS.map((color, i) => (
        <span
          key={color}
          className={cn("h-1.5 w-8 rounded-full", i >= level && "bg-brand-border")}
          style={i < level ? { backgroundColor: color } : undefined}
        />
      ))}
    </span>
  );
}
