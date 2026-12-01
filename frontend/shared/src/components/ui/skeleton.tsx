import * as React from "react";
import { cn } from "@meltiply/ui/utils";

export const Skeleton = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div
      ref={ref}
      aria-hidden="true"
      className={cn("animate-pulse rounded-control bg-muted", className)}
      {...props}
    />
  ),
);
Skeleton.displayName = "Skeleton";
