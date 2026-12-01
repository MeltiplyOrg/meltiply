import * as React from "react";
import {
  Tooltip as TooltipRoot,
  TooltipContent as TooltipContentPrimitive,
  TooltipTrigger as TooltipTriggerPrimitive,
} from "@ui-sdk/react/tooltip";
import { cn } from "@meltiply/ui/utils";

const TooltipDelayContext = React.createContext<number>(350);

export interface TooltipProviderProps {
  children: React.ReactNode;
  delayDuration?: number;
  skipDelayDuration?: number;
  disableHoverableContent?: boolean;
}

export function TooltipProvider({ delayDuration = 350, children }: TooltipProviderProps) {
  return (
    <TooltipDelayContext.Provider value={delayDuration}>{children}</TooltipDelayContext.Provider>
  );
}

type TooltipRootProps = React.ComponentPropsWithoutRef<typeof TooltipRoot>;

export interface TooltipProps extends Omit<TooltipRootProps, "onOpenChange"> {
  delayDuration?: number;
  onOpenChange?: (open: boolean) => void;
}

export function Tooltip({ delay, delayDuration, onOpenChange, ...props }: TooltipProps) {
  const defaultDelay = React.useContext(TooltipDelayContext);
  return (
    <TooltipRoot
      delay={delay ?? delayDuration ?? defaultDelay}
      onOpenChange={onOpenChange ? (open) => onOpenChange(open) : undefined}
      {...props}
    />
  );
}

type TooltipTriggerProps = Omit<
  React.ComponentPropsWithoutRef<typeof TooltipTriggerPrimitive>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
  asChild?: boolean;
};

export const TooltipTrigger = React.forwardRef<HTMLButtonElement, TooltipTriggerProps>(
  ({ asChild = false, children, render, ...props }, ref) => {
    if (asChild && React.isValidElement(children)) {
      return <TooltipTriggerPrimitive ref={ref} render={children} {...props} />;
    }
    return (
      <TooltipTriggerPrimitive ref={ref} render={render} {...props}>
        {children}
      </TooltipTriggerPrimitive>
    );
  },
);
TooltipTrigger.displayName = "TooltipTrigger";

type TooltipContentProps = Omit<
  React.ComponentPropsWithoutRef<typeof TooltipContentPrimitive>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
};

export const TooltipContent = React.forwardRef<HTMLDivElement, TooltipContentProps>(
  ({ className, side = "bottom", sideOffset = 6, ...props }, ref) => (
    <TooltipContentPrimitive
      ref={ref}
      sideOffset={sideOffset}
      side={side}
      render={(contentProps, state) => (
        <div {...contentProps} data-state={state.open ? "open" : "closed"} />
      )}
      className={cn(
        "pointer-events-none z-200 max-w-[min(320px,calc(100vw-16px))] rounded-(--tooltip-radius) bg-tooltip-bg px-1.75 py-1.25 text-(length:--font-size-micro) font-medium leading-none text-tooltip-fg transition-opacity duration-120 data-starting-style:opacity-0 data-ending-style:opacity-0 data-instant:transition-none motion-reduce:transition-none",
        className,
      )}
      {...props}
    />
  ),
);
TooltipContent.displayName = "TooltipContent";
