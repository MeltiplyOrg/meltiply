import * as React from "react";
import { cn } from "@meltiply/ui/utils";

export interface AlertProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: "default" | "destructive" | "info" | "warning";
}

export const Alert = React.forwardRef<HTMLDivElement, AlertProps>(
  ({ className, variant = "default", role, ...props }, ref) => (
    <div
      ref={ref}
      role={role ?? (variant === "default" || variant === "info" ? "status" : "alert")}
      className={cn(
        "relative flex w-full items-start gap-2.5 rounded-control border p-3 text-(length:--font-size-ui)",
        variant === "destructive"
          ? "border-red/30 bg-red-tint text-red"
          : variant === "warning"
            ? "border-orange/30 bg-orange-tint text-orange"
            : variant === "info"
              ? "border-accent/30 bg-accent-tint text-ink"
              : "border-line bg-surface text-ink",
        className,
      )}
      {...props}
    />
  ),
);
Alert.displayName = "Alert";
