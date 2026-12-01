import * as React from "react";
import {
  TimeInput as TimeInputPrimitive,
  TimeInputSegment as TimeInputSegmentPrimitive,
  type TimeInputState,
} from "@ui-sdk/react/time-input";
import { cn } from "@meltiply/ui/utils";
import { inputVariants } from "./input";

type TimeInputPrimitiveProps = React.ComponentPropsWithoutRef<typeof TimeInputPrimitive>;

export interface TimeInputProps extends Omit<
  TimeInputPrimitiveProps,
  "className" | "children" | "onValueChange"
> {
  className?: string;
  children?: React.ReactNode | ((state: TimeInputState) => React.ReactNode);
  onValueChange?: (value: string | null) => void;
}

export const TimeInput = React.forwardRef<HTMLDivElement, TimeInputProps>(
  ({ className, children, onValueChange, ...props }, ref) => (
    <TimeInputPrimitive
      ref={ref}
      className={inputVariants({
        className: cn(
          "cursor-text items-center tabular-nums focus-within:ring-2 focus-within:ring-ring data-disabled:cursor-not-allowed data-disabled:opacity-45",
          className,
        ),
      })}
      onValueChange={onValueChange ? (value) => onValueChange(value) : undefined}
      {...props}
    >
      {children ??
        (({ segments }) =>
          segments.map((segment) => <TimeInputSegment key={segment.key} segment={segment} />))}
    </TimeInputPrimitive>
  ),
);
TimeInput.displayName = "TimeInput";

type TimeInputSegmentPrimitiveProps = React.ComponentPropsWithoutRef<
  typeof TimeInputSegmentPrimitive
>;

export interface TimeInputSegmentProps extends Omit<TimeInputSegmentPrimitiveProps, "className"> {
  className?: string;
}

export const TimeInputSegment = React.forwardRef<HTMLInputElement, TimeInputSegmentProps>(
  ({ className, segment, ...props }, ref) => (
    <TimeInputSegmentPrimitive
      ref={ref}
      segment={segment}
      className={cn(
        "rounded-sm px-0.5 text-ink outline-none caret-accent data-empty:text-ink-3 data-[type=literal]:px-0",
        segment.editable &&
          "box-content w-[2ch] min-w-0 appearance-none border-0 bg-transparent text-center focus:bg-primary focus:text-primary-foreground",
        className,
      )}
      {...props}
    />
  ),
);
TimeInputSegment.displayName = "TimeInputSegment";
