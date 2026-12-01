import * as React from "react";
import {
  createMenuController,
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuItemIndicator,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
  type MenuController,
} from "@ui-sdk/react/menu";
import { Check } from "lucide-react";
import { cn } from "@meltiply/ui/utils";
import { useLegacyDialogEscapeBridge } from "../primitives/legacy-dialog-escape";
import { SlidingHighlight } from "../primitives/sliding-highlight";
import { useForwardedRef } from "../primitives/use-forwarded-ref";
import {
  SEGMENTED_INDICATOR,
  SEGMENTED_ITEM,
  SEGMENTED_TRACK,
} from "../primitives/segmented-chrome";

const MenuControllerContext = React.createContext<MenuController | null>(null);

type MenuProps = React.ComponentPropsWithoutRef<typeof Menu>;

export interface DropdownMenuProps extends Omit<MenuProps, "onOpenChange"> {
  onOpenChange?: (open: boolean) => void;
}

export function DropdownMenu({ onOpenChange, controller, children, ...props }: DropdownMenuProps) {
  const [fallbackController] = React.useState(() => createMenuController());
  const activeController = controller ?? fallbackController;
  return (
    <MenuControllerContext.Provider value={activeController}>
      <Menu
        controller={activeController}
        onOpenChange={onOpenChange ? (open) => onOpenChange(open) : undefined}
        {...props}
      >
        {children}
      </Menu>
    </MenuControllerContext.Provider>
  );
}

type DropdownMenuTriggerProps = Omit<
  React.ComponentPropsWithoutRef<typeof MenuTrigger>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
  asChild?: boolean;
};

export const DropdownMenuTrigger = React.forwardRef<HTMLButtonElement, DropdownMenuTriggerProps>(
  ({ asChild = false, children, render, ...props }, ref) => {
    if (asChild && React.isValidElement(children)) {
      return <MenuTrigger ref={ref} render={children} {...props} />;
    }
    return (
      <MenuTrigger ref={ref} render={render} {...props}>
        {children}
      </MenuTrigger>
    );
  },
);
DropdownMenuTrigger.displayName = "DropdownMenuTrigger";

type DropdownMenuRadioGroupProps = Omit<
  React.ComponentPropsWithoutRef<typeof MenuRadioGroup>,
  "value" | "defaultValue" | "onValueChange" | "className" | "children"
> & {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  variant?: "default" | "segment";
  className?: string;
  children?: React.ReactNode;
};

export const DropdownMenuRadioGroup = React.forwardRef<HTMLDivElement, DropdownMenuRadioGroupProps>(
  ({ className, children, variant = "default", onValueChange, ...props }, ref) => {
    const [groupRef, setRefs] = useForwardedRef(ref);

    return (
      <MenuRadioGroup
        ref={setRefs}
        onValueChange={onValueChange ? (value) => onValueChange(value) : undefined}
        className={cn(variant === "segment" && SEGMENTED_TRACK, className)}
        {...props}
      >
        {variant === "segment" && (
          <SlidingHighlight
            containerRef={groupRef}
            itemSelector="[data-segment-item]"
            activeSelector='[data-segment-item][data-checked], [data-segment-item][aria-checked="true"]'
            axis="x"
            className={SEGMENTED_INDICATOR}
          />
        )}
        {children}
      </MenuRadioGroup>
    );
  },
);
DropdownMenuRadioGroup.displayName = "DropdownMenuRadioGroup";

type DropdownMenuContentProps = Omit<
  React.ComponentPropsWithoutRef<typeof MenuContent>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
  highlight?: boolean;
};

export const DropdownMenuContent = React.forwardRef<HTMLDivElement, DropdownMenuContentProps>(
  ({ className, sideOffset = 4, highlight = true, children, ...props }, ref) => {
    const [contentRef, setRefs] = useForwardedRef(ref);
    const controller = React.useContext(MenuControllerContext);
    useLegacyDialogEscapeBridge(contentRef, controller);

    return (
      <MenuContent
        ref={setRefs}
        sideOffset={sideOffset}
        render={(contentProps, state) => (
          <div {...contentProps} data-state={state.open ? "open" : "closed"} />
        )}
        data-menu-surface=""
        data-menu-fit-trigger="dropdown"
        data-menu-plain={highlight ? undefined : ""}
        className={cn("z-50 select-none", className)}
        {...props}
      >
        {highlight && (
          <SlidingHighlight
            containerRef={contentRef}
            itemSelector="[data-dropdown-item]:not([data-segment-item])"
            deferUntilInteraction
          />
        )}
        {children}
      </MenuContent>
    );
  },
);
DropdownMenuContent.displayName = "DropdownMenuContent";

type DropdownMenuItemProps = Omit<
  React.ComponentPropsWithoutRef<typeof MenuItem>,
  "className" | "children" | "onSelect"
> & {
  className?: string;
  children?: React.ReactNode;
  onSelect?: (event: Event) => void;
};

export const DropdownMenuItem = React.forwardRef<HTMLDivElement, DropdownMenuItemProps>(
  ({ className, ...props }, ref) => (
    <MenuItem
      ref={ref}
      data-dropdown-item=""
      data-menu-item=""
      className={cn("cursor-default select-none", className)}
      {...props}
    />
  ),
);
DropdownMenuItem.displayName = "DropdownMenuItem";

type DropdownMenuCheckboxItemProps = Omit<
  React.ComponentPropsWithoutRef<typeof MenuCheckboxItem>,
  "value" | "checked" | "onCheckedChange" | "className" | "children"
> & {
  value?: string;
  checked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  onSelect?: (event: Event) => void;
  className?: string;
  children?: React.ReactNode;
};

export const DropdownMenuCheckboxItem = React.forwardRef<
  HTMLDivElement,
  DropdownMenuCheckboxItemProps
>(
  (
    {
      className,
      children,
      value,
      checked,
      onCheckedChange,
      onSelect: _onSelect,
      closeOnSelect = false,
      ...props
    },
    ref,
  ) => {
    const generatedId = React.useId();

    return (
      <MenuCheckboxItem
        ref={ref}
        value={value ?? generatedId}
        checked={checked}
        closeOnSelect={closeOnSelect}
        onCheckedChange={onCheckedChange ? (next) => onCheckedChange(next) : undefined}
        render={(itemProps, state) => (
          <div {...itemProps} data-state={state.checked ? "checked" : "unchecked"} />
        )}
        data-dropdown-item=""
        data-menu-item=""
        className={cn("cursor-default select-none pr-8", className)}
        {...props}
      >
        {children}
        <span data-menu-indicator="">
          <MenuItemIndicator>
            <Check className="size-4" aria-hidden="true" />
          </MenuItemIndicator>
        </span>
      </MenuCheckboxItem>
    );
  },
);
DropdownMenuCheckboxItem.displayName = "DropdownMenuCheckboxItem";

type DropdownMenuRadioItemProps = Omit<
  React.ComponentPropsWithoutRef<typeof MenuRadioItem>,
  "className" | "children"
> & {
  variant?: "default" | "segment";
  onSelect?: (event: Event) => void;
  className?: string;
  children?: React.ReactNode;
};

export const DropdownMenuRadioItem = React.forwardRef<HTMLDivElement, DropdownMenuRadioItemProps>(
  ({ className, children, variant = "default", onSelect, closeOnSelect, ...props }, ref) => (
    <MenuRadioItem
      ref={ref}
      closeOnSelect={
        closeOnSelect ?? (variant === "segment" || onSelect !== undefined ? false : true)
      }
      render={(itemProps, state) => (
        <div {...itemProps} data-state={state.checked ? "checked" : "unchecked"} />
      )}
      data-dropdown-item=""
      data-menu-item=""
      data-segment-item={variant === "segment" ? "" : undefined}
      className={cn(
        "cursor-default select-none",
        variant === "segment"
          ? cn(
              SEGMENTED_ITEM,
              "pointer-fine:min-h-6 flex-1 justify-center data-highlighted:text-ink data-checked:text-ink",
            )
          : "pr-8",
        className,
      )}
      {...props}
    >
      {children}
      {variant === "default" && (
        <span data-menu-indicator="">
          <MenuItemIndicator>
            <Check className="size-4" aria-hidden="true" />
          </MenuItemIndicator>
        </span>
      )}
    </MenuRadioItem>
  ),
);
DropdownMenuRadioItem.displayName = "DropdownMenuRadioItem";

export const DropdownMenuLabel = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>((props, ref) => <div ref={ref} data-menu-label="" {...props} />);
DropdownMenuLabel.displayName = "DropdownMenuLabel";

type DropdownMenuSeparatorProps = Omit<
  React.ComponentPropsWithoutRef<typeof MenuSeparator>,
  "className"
> & {
  className?: string;
};

export const DropdownMenuSeparator = React.forwardRef<HTMLDivElement, DropdownMenuSeparatorProps>(
  (props, ref) => <MenuSeparator ref={ref} data-menu-separator="" {...props} />,
);
DropdownMenuSeparator.displayName = "DropdownMenuSeparator";

export function FilterChecklist<Value extends string>({
  value,
  onValueChange,
  options,
  aggregateLabel,
  trigger,
  label,
  className,
}: {
  value: readonly Value[];
  onValueChange: (value: Value[]) => void;
  options: readonly { value: Value; label: React.ReactNode }[];
  aggregateLabel?: string;
  trigger: React.ReactElement;
  label?: string;
  className?: string;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className={className}
        {...(label ? { "aria-label": label, "aria-labelledby": undefined } : {})}
      >
        {aggregateLabel && (
          <>
            <DropdownMenuCheckboxItem
              value="__all__"
              checked={value.length === 0}
              onCheckedChange={() => onValueChange([])}
            >
              {aggregateLabel}
            </DropdownMenuCheckboxItem>
            <DropdownMenuSeparator />
          </>
        )}
        {options.map((option) => (
          <DropdownMenuCheckboxItem
            key={option.value}
            value={option.value}
            checked={value.includes(option.value)}
            onCheckedChange={() =>
              onValueChange(
                value.includes(option.value)
                  ? value.filter((selected) => selected !== option.value)
                  : [...value, option.value],
              )
            }
          >
            {option.label}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
