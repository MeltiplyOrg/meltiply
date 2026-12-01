import * as React from "react";
import { Switch as SwitchRoot, SwitchThumb } from "@ui-sdk/react/switch";
import { cn } from "@meltiply/ui/utils";

type SwitchRootProps = Omit<
  React.ComponentPropsWithoutRef<typeof SwitchRoot>,
  "className" | "onCheckedChange" | "children"
>;

export interface SwitchProps extends SwitchRootProps {
  className?: string;
  onCheckedChange?: (checked: boolean) => void;
}

function renderCheckedButton(
  props: React.ButtonHTMLAttributes<HTMLButtonElement>,
  state: { checked: boolean },
) {
  return <button {...props} data-state={state.checked ? "checked" : "unchecked"} />;
}

function renderCheckedSpan(
  props: React.HTMLAttributes<HTMLSpanElement>,
  state: { checked: boolean },
) {
  return <span {...props} data-state={state.checked ? "checked" : "unchecked"} />;
}

export const Switch = React.forwardRef<HTMLButtonElement, SwitchProps>(
  ({ className, onCheckedChange, ...props }, ref) => (
    <span className="inline-flex shrink-0 items-center justify-center pointer-coarse:min-h-11 pointer-coarse:min-w-11">
      <SwitchRoot
        ref={ref}
        render={renderCheckedButton}
        onCheckedChange={onCheckedChange ? (checked) => onCheckedChange(checked) : undefined}
        className={cn(
          "peer relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent shadow-btn transition-colors pointer-coarse:before:absolute pointer-coarse:before:-inset-x-1 pointer-coarse:before:-inset-y-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-45 data-disabled:cursor-not-allowed data-disabled:opacity-45 data-checked:bg-primary data-unchecked:bg-line-strong",
          className,
        )}
        {...props}
      >
        <SwitchThumb
          render={renderCheckedSpan}
          className="pointer-events-none block size-4 rounded-full bg-surface shadow-raised ring-0 transition-transform data-checked:translate-x-4 data-unchecked:translate-x-0 data-checked:bg-on-accent dark:data-unchecked:bg-ink-2"
        />
      </SwitchRoot>
    </span>
  ),
);
Switch.displayName = "Switch";
