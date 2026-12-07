import type * as React from "react";
import { cn } from "@meltiply/ui/utils";
import { useI18n } from "@/lib/i18n";
import { calendarCellClass, calendarEntriesClass, calendarRowsClass } from "./calendar-day-layout";
import type { CalendarPeriod } from "./calendar-dates";
import { SAMPLE_POST_ROWS } from "./post-sample";
import type { CalendarDayCell, PostRow } from "./types";

const CHIPS_PER_DAY = [2, 1, 0] as const;

export function CalendarSample({
  days,
  mode,
  timeline,
  canSchedule,
  hasSlots,
  renderChip,
}: {
  days: CalendarDayCell[];
  mode: CalendarPeriod;
  timeline: boolean;
  canSchedule: boolean;
  hasSlots: (date: Date) => boolean;
  renderChip: (row: PostRow) => React.ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div className={cn("grid h-full grid-cols-7", calendarRowsClass(mode, timeline))}>
      {days.map((cell, index) => (
        <div
          key={cell.date.toISOString()}
          className={cn(calendarCellClass(mode, timeline), "border-transparent")}
        >
          <div className={cn(mode === "week" && "border-b border-transparent p-2.5")}>
            <div
              className={cn(
                "pointer-coarse:h-11",
                mode === "week" ? "h-7" : canSchedule ? "h-6" : "h-5.5",
              )}
            />
          </div>
          <div
            className={cn(
              calendarEntriesClass(mode, timeline),
              mode === "month" && "pointer-coarse:[&>*+*]:hidden",
            )}
          >
            {mode === "month" && hasSlots(cell.date) && (
              <p className="px-1 text-(length:--font-size-micro)">
                {t("{filled} filled · {empty} unfilled", { filled: 0, empty: 0 })}
              </p>
            )}
            {SAMPLE_POST_ROWS.slice(0, CHIPS_PER_DAY[index % CHIPS_PER_DAY.length]).map(renderChip)}
          </div>
        </div>
      ))}
    </div>
  );
}
