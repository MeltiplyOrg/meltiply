import * as React from "react";
import {
  createSelectController,
  Select as SelectRoot,
  SelectContent as SelectContentPrimitive,
  SelectItem as SelectItemPrimitive,
  SelectItemIndicator,
  SelectSeparator as SelectSeparatorPrimitive,
  SelectTrigger as SelectTriggerPrimitive,
  SelectValue as SelectValuePrimitive,
} from "@ui-sdk/react/select";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "@meltiply/ui/utils";
import { useLegacyDialogEscapeBridge } from "../primitives/legacy-dialog-escape";
import { SlidingHighlight } from "../primitives/sliding-highlight";
import { useForwardedRef } from "../primitives/use-forwarded-ref";

type SelectRootProps = React.ComponentPropsWithoutRef<typeof SelectRoot<string, false>>;
type SelectControllerType = ReturnType<typeof createSelectController<string, false>>;

const SelectControllerContext = React.createContext<SelectControllerType | null>(null);

export interface SelectProps extends Omit<
  SelectRootProps,
  "value" | "defaultValue" | "onValueChange" | "onOpenChange" | "multiple"
> {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  onOpenChange?: (open: boolean) => void;
}

export function Select({
  value,
  defaultValue,
  onValueChange,
  onOpenChange,
  controller,
  children,
  ...props
}: SelectProps) {
  const [fallbackController] = React.useState(() => createSelectController<string, false>());
  const activeController = controller ?? fallbackController;
  return (
    <SelectControllerContext.Provider value={activeController}>
      <SelectRoot
        controller={activeController}
        value={value === "" ? null : value}
        defaultValue={defaultValue === "" ? null : defaultValue}
        onValueChange={
          onValueChange
            ? (next) => {
                if (next !== null) onValueChange(next);
              }
            : undefined
        }
        onOpenChange={onOpenChange ? (open) => onOpenChange(open) : undefined}
        {...props}
      >
        {children}
      </SelectRoot>
    </SelectControllerContext.Provider>
  );
}

type SelectValueProps = Omit<
  React.ComponentPropsWithoutRef<typeof SelectValuePrimitive>,
  "className"
> & {
  className?: string;
};

export const SelectValue = React.forwardRef<HTMLSpanElement, SelectValueProps>((props, ref) => (
  <SelectValuePrimitive ref={ref} {...props} />
));
SelectValue.displayName = "SelectValue";

type SelectTriggerProps = Omit<
  React.ComponentPropsWithoutRef<typeof SelectTriggerPrimitive>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
  asChild?: boolean;
};

export const SelectTrigger = React.forwardRef<HTMLButtonElement, SelectTriggerProps>(
  ({ className, children, asChild = false, render, onKeyDown, ...props }, ref) => {
    const controller = React.useContext(SelectControllerContext);
    const handleKeyDown: React.KeyboardEventHandler<HTMLButtonElement> = (event) => {
      onKeyDown?.(event);
      if (
        event.key === "Enter" &&
        !event.defaultPrevented &&
        !event.nativeEvent.isComposing &&
        controller &&
        !controller.isOpen()
      ) {
        event.preventDefault();
        void controller.open({ reason: "trigger-press", event: event.nativeEvent });
      }
    };
    if (asChild && React.isValidElement(children)) {
      return (
        <SelectTriggerPrimitive
          ref={ref}
          render={children}
          className={className}
          onKeyDown={handleKeyDown}
          {...props}
        />
      );
    }
    return (
      <SelectTriggerPrimitive
        ref={ref}
        render={render}
        onKeyDown={handleKeyDown}
        className={cn(
          "flex h-(--control-height) min-w-0 w-full touch-manipulation items-center justify-between gap-2 whitespace-nowrap rounded-control border border-line-strong bg-field px-2.5 text-(length:--font-size-field) transition-colors duration-150 pointer-coarse:min-h-11 placeholder:text-ink-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-45 aria-invalid:border-red aria-invalid:ring-2 aria-invalid:ring-red/20 [&>span]:line-clamp-1",
          className,
        )}
        {...props}
      >
        {children}
        <ChevronDown className="size-3.5 shrink-0 text-ink-3" aria-hidden="true" />
      </SelectTriggerPrimitive>
    );
  },
);
SelectTrigger.displayName = "SelectTrigger";

type SelectContentProps = Omit<
  React.ComponentPropsWithoutRef<typeof SelectContentPrimitive>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
  position?: "item-aligned" | "popper";
};

export const SelectContent = React.forwardRef<HTMLDivElement, SelectContentProps>(
  (
    { className, children, position = "popper", sideOffset = 4, alignItemWithTrigger, ...props },
    ref,
  ) => {
    const [contentRef, setRefs] = useForwardedRef(ref);
    const controller = React.useContext(SelectControllerContext);
    useLegacyDialogEscapeBridge(contentRef, controller);

    return (
      <SelectContentPrimitive
        ref={setRefs}
        sideOffset={sideOffset}
        alignItemWithTrigger={alignItemWithTrigger ?? position === "item-aligned"}
        render={(contentProps, state) => (
          <div {...contentProps} data-state={state.open ? "open" : "closed"} />
        )}
        data-menu-surface=""
        data-menu-fit-trigger="select"
        className={cn("z-50 select-none", className)}
        {...props}
      >
        <SlidingHighlight
          containerRef={contentRef}
          itemSelector="[data-dropdown-item]"
          activeSelector="[data-highlighted]"
          deferUntilInteraction
        />
        {children}
      </SelectContentPrimitive>
    );
  },
);
SelectContent.displayName = "SelectContent";

type SelectItemProps = Omit<
  React.ComponentPropsWithoutRef<typeof SelectItemPrimitive<string>>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
};

export const SelectItem = React.forwardRef<HTMLDivElement, SelectItemProps>(
  ({ className, children, ...props }, ref) => (
    <SelectItemPrimitive
      ref={ref}
      render={(itemProps, state) => (
        <div {...itemProps} data-state={state.selected ? "checked" : "unchecked"} />
      )}
      data-dropdown-item=""
      data-menu-item=""
      className={cn("cursor-default select-none pr-8", className)}
      {...props}
    >
      <span data-menu-indicator="">
        <SelectItemIndicator>
          <Check className="size-4" aria-hidden="true" />
        </SelectItemIndicator>
      </span>
      <span className="block w-full min-w-0 flex-1">{children}</span>
    </SelectItemPrimitive>
  ),
);
SelectItem.displayName = "SelectItem";

type SelectSeparatorProps = Omit<
  React.ComponentPropsWithoutRef<typeof SelectSeparatorPrimitive>,
  "className"
> & {
  className?: string;
};

export const SelectSeparator = React.forwardRef<HTMLDivElement, SelectSeparatorProps>(
  (props, ref) => <SelectSeparatorPrimitive ref={ref} data-menu-separator="" {...props} />,
);
SelectSeparator.displayName = "SelectSeparator";

interface FilterSelectOption<Value extends string> {
  value: Value;
  label: React.ReactNode;
}

export interface FilterSelectProps<Value extends string> {
  value: Value;
  onValueChange: (value: Value) => void;
  aggregateOption: FilterSelectOption<Value>;
  options: readonly FilterSelectOption<Value>[];
  trigger: React.ReactElement;
  ariaLabel: string;
  align?: "start" | "center" | "end";
  contentClassName?: string;
  disabled?: boolean;
}

export function FilterSelect<Value extends string>({
  value,
  onValueChange,
  aggregateOption,
  options,
  trigger,
  ariaLabel,
  align = "start",
  contentClassName,
  disabled = false,
}: FilterSelectProps<Value>) {
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (next === aggregateOption.value) {
          onValueChange(aggregateOption.value);
          return;
        }
        const matched = options.find((option) => option.value === next);
        if (matched) onValueChange(matched.value);
      }}
      disabled={disabled}
    >
      <SelectTrigger asChild aria-label={ariaLabel}>
        {trigger}
      </SelectTrigger>
      <SelectContent align={align} className={contentClassName} aria-label={ariaLabel}>
        <SelectItem value={aggregateOption.value}>{aggregateOption.label}</SelectItem>
        {options.length > 0 ? <SelectSeparator /> : null}
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
