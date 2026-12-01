import * as React from "react";
import {
  Avatar as AvatarPrimitive,
  AvatarFallback as AvatarFallbackPrimitive,
  AvatarImage as AvatarImagePrimitive,
} from "@ui-sdk/react/avatar";
import { cn } from "@meltiply/ui/utils";

type AvatarProps = Omit<React.ComponentPropsWithoutRef<typeof AvatarPrimitive>, "className"> & {
  className?: string;
};

export const Avatar = React.forwardRef<HTMLSpanElement, AvatarProps>(
  ({ className, ...props }, ref) => (
    <AvatarPrimitive
      ref={ref}
      className={cn(
        "relative flex size-9 shrink-0 overflow-hidden rounded-full border border-border",
        className,
      )}
      {...props}
    />
  ),
);
Avatar.displayName = "Avatar";

type AvatarImageProps = Omit<
  React.ComponentPropsWithoutRef<typeof AvatarImagePrimitive>,
  "className"
> & {
  className?: string;
};

export const AvatarImage = React.forwardRef<HTMLImageElement, AvatarImageProps>(
  ({ className, ...props }, ref) => (
    <AvatarImagePrimitive
      ref={ref}
      className={cn("aspect-square size-full object-cover", className)}
      {...props}
    />
  ),
);
AvatarImage.displayName = "AvatarImage";

type AvatarFallbackProps = Omit<
  React.ComponentPropsWithoutRef<typeof AvatarFallbackPrimitive>,
  "className"
> & {
  className?: string;
};

export const AvatarFallback = React.forwardRef<HTMLSpanElement, AvatarFallbackProps>(
  ({ className, ...props }, ref) => (
    <AvatarFallbackPrimitive
      ref={ref}
      className={cn(
        "flex size-full items-center justify-center rounded-full bg-muted font-mono text-xs text-muted-foreground",
        className,
      )}
      {...props}
    />
  ),
);
AvatarFallback.displayName = "AvatarFallback";
