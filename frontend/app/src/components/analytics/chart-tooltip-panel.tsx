import type React from "react";
import { cn } from "@meltiply/ui/utils";

export interface ChartTooltipPanelRow {
  key: string;
  label: React.ReactNode;
  value: React.ReactNode;
}

export function ChartTooltipPanel({
  title,
  rows,
  footer,
  className,
}: {
  title?: React.ReactNode;
  rows: readonly ChartTooltipPanelRow[];
  footer?: React.ReactNode;
  className?: string;
}): React.ReactElement {
  return (
    <div
      className={cn(
        "grid min-w-44 gap-1.5 rounded-control border border-line bg-surface px-2.5 py-1.5 text-xs shadow-overlay",
        className,
      )}
    >
      {title !== undefined && <div className="font-medium text-ink">{title}</div>}
      {rows.map((row) => (
        <div key={row.key} className="flex items-baseline justify-between gap-4">
          <span className="text-ink-2">{row.label}</span>
          <span className="font-mono font-medium tabular-nums text-ink">{row.value}</span>
        </div>
      ))}
      {footer}
    </div>
  );
}
