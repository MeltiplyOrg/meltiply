import * as React from "react";
import {
  Tabs as TabsRoot,
  TabsList as TabsListPrimitive,
  TabsPanel,
  TabsTab,
} from "@ui-sdk/react/tabs";
import { SlidingHighlight } from "../primitives/sliding-highlight";
import { useForwardedRef } from "../primitives/use-forwarded-ref";
import {
  SEGMENTED_INDICATOR,
  SEGMENTED_ITEM,
  SEGMENTED_TRACK,
} from "../primitives/segmented-chrome";
import { cn } from "@meltiply/ui/utils";

function renderActiveTabButton(
  props: React.ButtonHTMLAttributes<HTMLButtonElement>,
  state: { selected: boolean },
) {
  return <button {...props} data-state={state.selected ? "active" : "inactive"} />;
}

function renderActiveTabPanel(
  props: React.HTMLAttributes<HTMLDivElement>,
  state: { selected: boolean },
) {
  return <div {...props} data-state={state.selected ? "active" : "inactive"} />;
}

type TabsRootProps = React.ComponentPropsWithoutRef<typeof TabsRoot>;

export interface TabsProps extends Omit<TabsRootProps, "value" | "defaultValue" | "onValueChange"> {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
}

export const Tabs = React.forwardRef<HTMLDivElement, TabsProps>(
  ({ value, defaultValue, onValueChange, ...props }, ref) => (
    <TabsRoot
      ref={ref}
      value={value}
      defaultValue={defaultValue}
      onValueChange={
        onValueChange
          ? (next) => {
              if (next !== null) onValueChange(next);
            }
          : undefined
      }
      {...props}
    />
  ),
);
Tabs.displayName = "Tabs";

type TabsListProps = Omit<
  React.ComponentPropsWithoutRef<typeof TabsListPrimitive>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
  variant?: "segment" | "line" | "navigation";
  indicatorClassName?: string;
};

const listStyles = {
  segment: SEGMENTED_TRACK,
  line: "relative flex min-h-10 items-center justify-start gap-6 border-b border-line",
  navigation: "flex flex-col items-stretch gap-1",
};

const indicatorStyles = {
  segment: SEGMENTED_INDICATOR,
  line: "-bottom-px h-0.5 rounded-none border-transparent bg-accent shadow-none",
};

export const TabsList = React.forwardRef<HTMLDivElement, TabsListProps>(
  ({ variant = "segment", className, indicatorClassName, children, ...props }, ref) => {
    const [listRef, setRefs] = useForwardedRef(ref);

    return (
      <TabsListPrimitive
        ref={setRefs}
        data-variant={variant}
        className={cn("group/tabs text-ink-2", listStyles[variant], className)}
        {...props}
      >
        {variant !== "navigation" && (
          <SlidingHighlight
            containerRef={listRef}
            itemSelector='[role="tab"]'
            activeSelector='[data-selected], [aria-selected="true"]'
            axis="x"
            className={cn(indicatorStyles[variant], indicatorClassName)}
          />
        )}
        {children}
      </TabsListPrimitive>
    );
  },
);
TabsList.displayName = "TabsList";

type TabsTriggerProps = Omit<React.ComponentPropsWithoutRef<typeof TabsTab>, "className"> & {
  className?: string;
};

export const TabsTrigger = React.forwardRef<HTMLButtonElement, TabsTriggerProps>(
  ({ className, ...props }, ref) => (
    <TabsTab
      ref={ref}
      render={renderActiveTabButton}
      className={cn(
        SEGMENTED_ITEM,
        "data-selected:text-ink group-data-[variant=line]/tabs:h-10 group-data-[variant=line]/tabs:rounded-none group-data-[variant=line]/tabs:border-b-2 group-data-[variant=line]/tabs:border-transparent group-data-[variant=line]/tabs:px-0 group-data-[variant=navigation]/tabs:h-8 group-data-[variant=navigation]/tabs:justify-start group-data-[variant=navigation]/tabs:data-selected:bg-hover-2",
        className,
      )}
      {...props}
    />
  ),
);
TabsTrigger.displayName = "TabsTrigger";

type TabsContentProps = Omit<React.ComponentPropsWithoutRef<typeof TabsPanel>, "className"> & {
  className?: string;
};

export const TabsContent = React.forwardRef<HTMLDivElement, TabsContentProps>(
  ({ className, ...props }, ref) => (
    <TabsPanel
      ref={ref}
      render={renderActiveTabPanel}
      className={cn("mt-4 outline-none focus-visible:ring-2 focus-visible:ring-ring", className)}
      {...props}
    />
  ),
);
TabsContent.displayName = "TabsContent";
