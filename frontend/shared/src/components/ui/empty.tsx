import * as React from "react";
import { cn } from "@meltiply/ui/utils";

export const Empty = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div
      ref={ref}
      className={cn(
        "flex min-h-60 flex-col items-center justify-center gap-3.5 rounded-card p-8 text-center animate-in fade-in-50",
        className,
      )}
      {...props}
    />
  ),
);
Empty.displayName = "Empty";

export const EmptyIcon = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, children, ...props }, ref) => (
    <div
      ref={ref}
      className={cn(
        "flex size-12 items-center justify-center rounded-full bg-inset text-ink-3",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  ),
);
EmptyIcon.displayName = "EmptyIcon";

export const EmptyTitle = React.forwardRef<
  HTMLHeadingElement,
  React.HTMLAttributes<HTMLHeadingElement>
>(({ className, ...props }, ref) => (
  <h3
    ref={ref}
    className={cn("text-base font-semibold tracking-tight text-ink", className)}
    {...props}
  />
));
EmptyTitle.displayName = "EmptyTitle";

export const EmptyDescription = React.forwardRef<
  HTMLParagraphElement,
  React.HTMLAttributes<HTMLParagraphElement>
>(({ className, ...props }, ref) => (
  <p
    ref={ref}
    className={cn("max-w-sm text-(length:--font-size-ui) text-ink-2", className)}
    {...props}
  />
));
EmptyDescription.displayName = "EmptyDescription";
