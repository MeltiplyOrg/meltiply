import * as React from "react";
import { cn } from "@meltiply/ui/utils";

export type InputProps = React.InputHTMLAttributes<HTMLInputElement>;

export function inputVariants({ type, className }: Pick<InputProps, "type" | "className"> = {}) {
  return cn(
    type === "checkbox" || type === "radio"
      ? "size-4 shrink-0 accent-primary transition-colors pointer-coarse:size-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-45 aria-invalid:ring-2 aria-invalid:ring-red/20"
      : "flex h-(--control-height) min-w-0 w-full rounded-control border border-line-strong bg-field px-2.5 py-1 text-(length:--font-size-field) transition-colors duration-150 pointer-coarse:min-h-11 pointer-coarse:text-base file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-ink-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-45 aria-invalid:border-red aria-invalid:ring-2 aria-invalid:ring-red/20",
    className,
  );
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, type, ...props }, ref) => {
    return (
      <input type={type} className={inputVariants({ type, className })} ref={ref} {...props} />
    );
  },
);
Input.displayName = "Input";

export interface SelectionCheckboxProps extends Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  "type" | "children"
> {
  label?: string;
  inputClassName?: string;
}

export const SelectionCheckbox = React.forwardRef<HTMLInputElement, SelectionCheckboxProps>(
  ({ label, className, inputClassName, onClick, "aria-label": ariaLabel, ...props }, ref) => {
    return (
      <label
        className={cn(
          "inline-flex shrink-0 items-center justify-center pointer-coarse:min-h-11 pointer-coarse:min-w-11",
          className,
        )}
        onClick={(event) => event.stopPropagation()}
      >
        <Input
          ref={ref}
          type="checkbox"
          aria-label={ariaLabel ?? label}
          className={inputClassName}
          onClick={onClick}
          {...props}
        />
      </label>
    );
  },
);
SelectionCheckbox.displayName = "SelectionCheckbox";
