import { cn } from "@meltiply/ui/utils";
import type { CalendarPeriod } from "./calendar-dates";

export function calendarRowsClass(mode: CalendarPeriod, timeline: boolean): string {
  if (mode === "week") return "grid-rows-1";
  return timeline
    ? "auto-rows-min sm:auto-rows-[minmax(112px,1fr)]"
    : "auto-rows-[minmax(112px,1fr)]";
}

export function calendarCellClass(mode: CalendarPeriod, timeline: boolean): string {
  return cn(
    "flex min-w-0 flex-col border-b border-r border-line [&:nth-child(7n)]:border-r-0",
    mode === "month" ? (timeline ? "gap-0.75 p-1 sm:p-1.5" : "gap-0.75 p-1.5") : "min-h-0",
  );
}

export function calendarEntriesClass(mode: CalendarPeriod, timeline: boolean): string {
  return cn(
    "flex min-w-0 flex-col",
    mode === "month" ? "gap-0.75" : "flex-1 gap-1.5 overflow-y-auto p-2",
    timeline && mode === "month" && "hidden sm:flex",
  );
}
