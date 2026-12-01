import * as React from "react";
import { renderElement } from "@ui-sdk/react/primitive";
import { Loader2 } from "lucide-react";
import { cn } from "@meltiply/ui/utils";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  asChild?: boolean;
  loading?: boolean;
  variant?: "default" | "destructive" | "outline" | "secondary" | "ghost" | "link";
  size?: "default" | "sm" | "lg" | "icon";
}

const variantStyles: Record<NonNullable<ButtonProps["variant"]>, string> = {
  default: "bg-primary text-primary-foreground shadow-btn hover:bg-primary/90 active:bg-primary/80",
  destructive:
    "bg-destructive text-destructive-foreground shadow-btn hover:bg-destructive/90 active:bg-destructive/80",
  outline:
    "border border-line-strong bg-surface text-ink shadow-btn hover:bg-hover active:bg-hover-2",
  secondary: "bg-secondary text-secondary-foreground hover:bg-hover-2 active:bg-hover-2",
  ghost: "text-ink-2 hover:bg-hover hover:text-ink active:bg-hover-2",
  link: "text-accent-ink underline-offset-4 hover:underline",
};

const sizeStyles: Record<NonNullable<ButtonProps["size"]>, string> = {
  default: "h-(--control-height) px-[11px] text-(length:--font-size-control)",
  sm: "h-(--control-height-sm) px-2 text-xs",
  lg: "h-9 px-3.5 text-(length:--font-size-ui)",
  icon: "size-(--control-height) pointer-coarse:min-w-11",
};

export function buttonVariants(options?: {
  variant?: ButtonProps["variant"];
  size?: ButtonProps["size"];
  className?: string;
}): string {
  return cn(
    "inline-flex touch-manipulation items-center justify-center gap-1.5 whitespace-nowrap rounded-control font-medium transition-colors duration-150 pointer-coarse:min-h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:pointer-events-none disabled:opacity-45 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 [&_svg]:shrink-0",
    variantStyles[options?.variant ?? "default"],
    sizeStyles[options?.size ?? "default"],
    options?.className,
  );
}

function blockDisabledClick(event: React.MouseEvent<HTMLElement>) {
  event.preventDefault();
  event.stopPropagation();
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant,
      size = "default",
      asChild = false,
      loading = false,
      disabled,
      children,
      onClick,
      ...props
    },
    ref,
  ) => {
    const isDisabled = Boolean(disabled || loading);
    const mergedClassName = buttonVariants({ variant, size, className });

    if (asChild) {
      if (!React.isValidElement<React.HTMLAttributes<HTMLElement>>(children)) {
        return null;
      }
      const slotProps = {
        ...props,
        className: mergedClassName,
        ref,
        "aria-busy": loading || undefined,
        "aria-disabled": isDisabled ? true : undefined,
        onClick: isDisabled ? undefined : onClick,
      };
      const target = isDisabled
        ? React.cloneElement(children, { onClick: blockDisabledClick })
        : children;
      return renderElement("button", slotProps, target);
    }

    return (
      <button
        className={mergedClassName}
        ref={ref}
        aria-busy={loading || undefined}
        disabled={isDisabled}
        onClick={onClick}
        {...props}
      >
        {loading ? (
          <>
            <Loader2 className="animate-spin" aria-hidden="true" />
            {children}
          </>
        ) : (
          children
        )}
      </button>
    );
  },
);
Button.displayName = "Button";
