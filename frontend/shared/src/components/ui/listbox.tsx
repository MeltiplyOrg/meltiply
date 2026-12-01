import * as React from "react";
import {
  Listbox as ListboxPrimitive,
  ListboxItem as ListboxItemPrimitive,
  ListboxItemIndicator as ListboxItemIndicatorPrimitive,
} from "@ui-sdk/react/listbox";
import { cn } from "@meltiply/ui/utils";

type ListboxPrimitiveProps = React.ComponentPropsWithoutRef<typeof ListboxPrimitive<string, false>>;

export interface ListboxProps extends Omit<
  ListboxPrimitiveProps,
  "className" | "children" | "multiple" | "value" | "defaultValue" | "onValueChange"
> {
  className?: string;
  children?: React.ReactNode;
  value?: string | null;
  defaultValue?: string | null;
  onValueChange?: (value: string | null) => void;
}

export const Listbox = React.forwardRef<HTMLDivElement, ListboxProps>(
  ({ className, value, defaultValue, onValueChange, ...props }, ref) => (
    <ListboxPrimitive<string, false>
      ref={ref}
      value={value}
      defaultValue={defaultValue}
      className={cn("outline-none", className)}
      onValueChange={onValueChange ? (next) => onValueChange(next) : undefined}
      {...props}
    />
  ),
);
Listbox.displayName = "Listbox";

type ListboxItemPrimitiveProps = React.ComponentPropsWithoutRef<
  typeof ListboxItemPrimitive<string>
>;

export interface ListboxItemProps extends Omit<
  ListboxItemPrimitiveProps,
  "className" | "children"
> {
  className?: string;
  children?: React.ReactNode;
}

export const ListboxItem = React.forwardRef<HTMLDivElement, ListboxItemProps>(
  ({ className, ...props }, ref) => (
    <ListboxItemPrimitive
      ref={ref}
      data-menu-item=""
      className={cn("cursor-default pr-8", className)}
      {...props}
    />
  ),
);
ListboxItem.displayName = "ListboxItem";

type ListboxItemIndicatorPrimitiveProps = React.ComponentPropsWithoutRef<
  typeof ListboxItemIndicatorPrimitive
>;

export interface ListboxItemIndicatorProps extends Omit<
  ListboxItemIndicatorPrimitiveProps,
  "className" | "children"
> {
  className?: string;
  children?: React.ReactNode;
}

export const ListboxItemIndicator = React.forwardRef<HTMLSpanElement, ListboxItemIndicatorProps>(
  ({ className, ...props }, ref) => (
    <ListboxItemIndicatorPrimitive
      ref={ref}
      data-menu-indicator=""
      className={className}
      {...props}
    />
  ),
);
ListboxItemIndicator.displayName = "ListboxItemIndicator";
