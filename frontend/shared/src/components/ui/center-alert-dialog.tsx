import * as React from "react";
import {
  AlertDialog as AlertDialogRoot,
  AlertDialogBackdrop as AlertDialogBackdropPrimitive,
  AlertDialogClose as AlertDialogClosePrimitive,
  AlertDialogContent as AlertDialogContentPrimitive,
  AlertDialogDescription as AlertDialogDescriptionPrimitive,
  AlertDialogTitle as AlertDialogTitlePrimitive,
} from "@ui-sdk/react/alert-dialog";
import { cn } from "@meltiply/ui/utils";
import { renderOpenDiv } from "../primitives/state-render";
import { useForwardedRef } from "../primitives/use-forwarded-ref";
import { buttonVariants } from "./button";
import { useCenterDialogMorph } from "./center-dialog-motion";
import { useDialogOpenerFocus, type DialogAutoFocusEventHandler } from "./dialog-opener-focus";
import { dialogChrome } from "./dialog-chrome";

type AlertDialogRootProps = React.ComponentPropsWithoutRef<typeof AlertDialogRoot>;

export interface CenterAlertDialogProps extends Omit<AlertDialogRootProps, "onOpenChange"> {
  onOpenChange?: (open: boolean) => void;
}

export function CenterAlertDialog({ onOpenChange, ...props }: CenterAlertDialogProps) {
  return (
    <AlertDialogRoot
      onOpenChange={onOpenChange ? (open) => onOpenChange(open) : undefined}
      {...props}
    />
  );
}

type AlertDialogOverlayProps = Omit<
  React.ComponentPropsWithoutRef<typeof AlertDialogBackdropPrimitive>,
  "className" | "children"
> & {
  className?: string;
};

const AlertDialogOverlay = React.forwardRef<HTMLDivElement, AlertDialogOverlayProps>(
  ({ className, ...props }, ref) => (
    <AlertDialogBackdropPrimitive
      ref={ref}
      render={renderOpenDiv}
      data-dialog-backdrop=""
      className={cn(dialogChrome.backdrop, "m-0 size-full", className)}
      {...props}
    />
  ),
);
AlertDialogOverlay.displayName = "AlertDialogOverlay";

export interface CenterAlertDialogContentProps extends Omit<
  React.ComponentPropsWithoutRef<typeof AlertDialogContentPrimitive>,
  "className" | "children"
> {
  className?: string;
  children?: React.ReactNode;
  onOpenAutoFocus?: DialogAutoFocusEventHandler;
  onCloseAutoFocus?: DialogAutoFocusEventHandler;
}

function findAlertDialogCancelTarget(container: HTMLElement | null): HTMLElement | null {
  if (!container) return null;
  const cancel = container.querySelector<HTMLElement>(
    '[data-alert-dialog-cancel]:not([disabled]):not([aria-disabled="true"])',
  );
  if (cancel) return cancel;
  const safeClose = container.querySelector<HTMLElement>(
    '[data-slot="alert-dialog-close"]:not([data-alert-dialog-action]):not([disabled]):not([aria-disabled="true"])',
  );
  return safeClose ?? container;
}

export const CenterAlertDialogContent = React.forwardRef<
  HTMLDivElement,
  CenterAlertDialogContentProps
>(
  (
    { className, children, initialFocus, finalFocus, onOpenAutoFocus, onCloseAutoFocus, ...props },
    ref,
  ) => {
    const [contentRef, setContentRef] = useForwardedRef(ref);
    const boxRef = useCenterDialogMorph(setContentRef);
    const defaultInitialFocus = React.useCallback(
      () => findAlertDialogCancelTarget(contentRef.current),
      [contentRef],
    );
    const {
      captureOpener,
      initialFocus: resolvedInitialFocus,
      finalFocus: resolvedFinalFocus,
    } = useDialogOpenerFocus({
      defaultInitialFocus,
      preferCloseOnAuto: true,
      initialFocus,
      finalFocus,
      onOpenAutoFocus,
      onCloseAutoFocus,
      contentRef,
    });

    const attachRef = React.useCallback(
      (node: HTMLDivElement | null) => {
        captureOpener(node);
        boxRef(node);
      },
      [boxRef, captureOpener],
    );

    return (
      <>
        <AlertDialogOverlay />
        <AlertDialogContentPrimitive
          ref={attachRef}
          initialFocus={resolvedInitialFocus}
          finalFocus={resolvedFinalFocus}
          render={renderOpenDiv}
          className={cn(dialogChrome.surface, "m-0 right-auto bottom-auto max-w-md", className)}
          data-lenis-prevent=""
          data-dialog-surface=""
          {...props}
        >
          {children}
        </AlertDialogContentPrimitive>
      </>
    );
  },
);
CenterAlertDialogContent.displayName = "CenterAlertDialogContent";

export const CenterAlertDialogHeader = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn(dialogChrome.header, className)} {...props} />
);
CenterAlertDialogHeader.displayName = "CenterAlertDialogHeader";

export const CenterAlertDialogFooter = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn(dialogChrome.footer, className)} {...props} />
);
CenterAlertDialogFooter.displayName = "CenterAlertDialogFooter";

type CenterAlertDialogTitleProps = Omit<
  React.ComponentPropsWithoutRef<typeof AlertDialogTitlePrimitive>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
};

export const CenterAlertDialogTitle = React.forwardRef<
  HTMLHeadingElement,
  CenterAlertDialogTitleProps
>(({ className, ...props }, ref) => (
  <AlertDialogTitlePrimitive ref={ref} className={cn(dialogChrome.title, className)} {...props} />
));
CenterAlertDialogTitle.displayName = "CenterAlertDialogTitle";

type CenterAlertDialogDescriptionProps = Omit<
  React.ComponentPropsWithoutRef<typeof AlertDialogDescriptionPrimitive>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
};

export const CenterAlertDialogDescription = React.forwardRef<
  HTMLParagraphElement,
  CenterAlertDialogDescriptionProps
>(({ className, ...props }, ref) => (
  <AlertDialogDescriptionPrimitive
    ref={ref}
    className={cn(dialogChrome.description, className)}
    {...props}
  />
));
CenterAlertDialogDescription.displayName = "CenterAlertDialogDescription";

type CenterAlertDialogButtonProps = Omit<
  React.ComponentPropsWithoutRef<typeof AlertDialogClosePrimitive>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
  asChild?: boolean;
};

export const CenterAlertDialogAction = React.forwardRef<
  HTMLButtonElement,
  CenterAlertDialogButtonProps
>(({ className, value = "confirm", asChild = false, children, render, ...props }, ref) => {
  const classes = cn(buttonVariants({ variant: "destructive" }), className);
  if (asChild && React.isValidElement(children)) {
    return (
      <AlertDialogClosePrimitive
        ref={ref}
        value={value}
        data-alert-dialog-action=""
        className={classes}
        render={children}
        {...props}
      />
    );
  }
  return (
    <AlertDialogClosePrimitive
      ref={ref}
      value={value}
      data-alert-dialog-action=""
      className={classes}
      render={render}
      {...props}
    >
      {children}
    </AlertDialogClosePrimitive>
  );
});
CenterAlertDialogAction.displayName = "CenterAlertDialogAction";

export const CenterAlertDialogCancel = React.forwardRef<
  HTMLButtonElement,
  CenterAlertDialogButtonProps
>(({ className, asChild = false, children, render, ...props }, ref) => {
  const classes = cn(buttonVariants({ variant: "outline" }), className);
  if (asChild && React.isValidElement(children)) {
    return (
      <AlertDialogClosePrimitive
        ref={ref}
        data-alert-dialog-cancel=""
        className={classes}
        render={children}
        {...props}
      />
    );
  }
  return (
    <AlertDialogClosePrimitive
      ref={ref}
      data-alert-dialog-cancel=""
      className={classes}
      render={render}
      {...props}
    >
      {children}
    </AlertDialogClosePrimitive>
  );
});
CenterAlertDialogCancel.displayName = "CenterAlertDialogCancel";
