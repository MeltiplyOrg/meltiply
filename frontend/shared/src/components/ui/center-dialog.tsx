import * as React from "react";
import {
  Dialog as DialogRoot,
  DialogBackdrop as DialogBackdropPrimitive,
  DialogClose as DialogClosePrimitive,
  DialogContent as DialogContentPrimitive,
  DialogDescription as DialogDescriptionPrimitive,
  DialogTitle as DialogTitlePrimitive,
  DialogTrigger as DialogTriggerPrimitive,
} from "@ui-sdk/react/dialog";
import { X } from "lucide-react";
import { cn } from "@meltiply/ui/utils";
import { renderOpenDiv } from "../primitives/state-render";
import { useForwardedRef } from "../primitives/use-forwarded-ref";
import { useCenterDialogMorph } from "./center-dialog-motion";
import { useDialogOpenerFocus, type DialogAutoFocusEventHandler } from "./dialog-opener-focus";
import { Button } from "./button";
import { dialogChrome } from "./dialog-chrome";

interface DialogDismissHandlers {
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  onInteractOutside?: (event: Event) => void;
}

const CenterDialogDismissContext =
  React.createContext<React.MutableRefObject<DialogDismissHandlers> | null>(null);

type DialogRootProps = React.ComponentPropsWithoutRef<typeof DialogRoot>;

export interface CenterDialogProps extends Omit<DialogRootProps, "onOpenChange"> {
  onOpenChange?: (open: boolean) => void;
}

function callWithOwnVeto<E extends Event>(handler: (event: E) => void, event: E): boolean {
  let vetoed = false;
  const originalPreventDefault = event.preventDefault;
  const hasOwnPreventDefault = Object.prototype.hasOwnProperty.call(event, "preventDefault");
  Object.defineProperty(event, "preventDefault", {
    configurable: true,
    writable: true,
    value() {
      vetoed = true;
      originalPreventDefault.call(event);
    },
  });
  try {
    handler(event);
  } finally {
    if (hasOwnPreventDefault) {
      Object.defineProperty(event, "preventDefault", {
        configurable: true,
        writable: true,
        value: originalPreventDefault,
      });
    } else {
      delete (event as { preventDefault?: () => void }).preventDefault;
    }
  }
  return vetoed;
}

export function CenterDialog({ onOpenChange, children, ...props }: CenterDialogProps) {
  const dismissHandlersRef = React.useRef<DialogDismissHandlers>({});
  return (
    <CenterDialogDismissContext.Provider value={dismissHandlersRef}>
      <DialogRoot
        onOpenChange={(next, details) => {
          if (
            !next &&
            details.reason === "escape-key" &&
            dismissHandlersRef.current.onEscapeKeyDown
          ) {
            const event =
              details.event ?? new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
            if (callWithOwnVeto(dismissHandlersRef.current.onEscapeKeyDown, event)) {
              details.cancel();
              return;
            }
          }
          if (
            !next &&
            details.reason === "outside-press" &&
            dismissHandlersRef.current.onInteractOutside
          ) {
            const event = details.event ?? new Event("interact-outside", { cancelable: true });
            if (callWithOwnVeto(dismissHandlersRef.current.onInteractOutside, event)) {
              details.cancel();
              return;
            }
          }
          onOpenChange?.(next);
        }}
        {...props}
      >
        {children}
      </DialogRoot>
    </CenterDialogDismissContext.Provider>
  );
}

type CenterDialogTriggerProps = Omit<
  React.ComponentPropsWithoutRef<typeof DialogTriggerPrimitive>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
  asChild?: boolean;
};

export const CenterDialogTrigger = React.forwardRef<HTMLButtonElement, CenterDialogTriggerProps>(
  ({ asChild = false, children, render, ...props }, ref) => {
    if (asChild && React.isValidElement(children)) {
      return <DialogTriggerPrimitive ref={ref} render={children} {...props} />;
    }
    return (
      <DialogTriggerPrimitive ref={ref} render={render} {...props}>
        {children}
      </DialogTriggerPrimitive>
    );
  },
);
CenterDialogTrigger.displayName = "CenterDialogTrigger";

type DialogOverlayProps = Omit<
  React.ComponentPropsWithoutRef<typeof DialogBackdropPrimitive>,
  "className" | "children"
> & {
  className?: string;
};

const DialogOverlay = React.forwardRef<HTMLDivElement, DialogOverlayProps>(
  ({ className, ...props }, ref) => (
    <DialogBackdropPrimitive
      ref={ref}
      render={renderOpenDiv}
      data-dialog-backdrop=""
      className={cn(dialogChrome.backdrop, "m-0 size-full", className)}
      {...props}
    />
  ),
);
DialogOverlay.displayName = "DialogOverlay";

export interface CenterDialogContentProps extends Omit<
  React.ComponentPropsWithoutRef<typeof DialogContentPrimitive>,
  "className" | "children"
> {
  className?: string;
  children?: React.ReactNode;
  closeLabel?: string;
  onOpenAutoFocus?: DialogAutoFocusEventHandler;
  onCloseAutoFocus?: DialogAutoFocusEventHandler;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  onInteractOutside?: (event: Event) => void;
}

export const CenterDialogContent = React.forwardRef<HTMLDivElement, CenterDialogContentProps>(
  (
    {
      className,
      children,
      closeLabel = "Close",
      initialFocus,
      finalFocus,
      onOpenAutoFocus,
      onCloseAutoFocus,
      onEscapeKeyDown,
      onInteractOutside,
      ...props
    },
    ref,
  ) => {
    const [contentRef, setContentRef] = useForwardedRef(ref);
    const boxRef = useCenterDialogMorph(setContentRef);
    const dismissHandlersRef = React.useContext(CenterDialogDismissContext);

    React.useLayoutEffect(() => {
      if (!dismissHandlersRef) return;
      dismissHandlersRef.current = { onEscapeKeyDown, onInteractOutside };
      return () => {
        dismissHandlersRef.current = {};
      };
    }, [dismissHandlersRef, onEscapeKeyDown, onInteractOutside]);

    const {
      captureOpener,
      initialFocus: resolvedInitialFocus,
      finalFocus: resolvedFinalFocus,
    } = useDialogOpenerFocus({
      defaultInitialFocus: "auto",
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
        <DialogOverlay />
        <DialogContentPrimitive
          ref={attachRef}
          initialFocus={resolvedInitialFocus}
          finalFocus={resolvedFinalFocus}
          render={renderOpenDiv}
          className={cn(dialogChrome.surface, "m-0 right-auto bottom-auto max-w-lg", className)}
          data-dialog-surface=""
          data-lenis-prevent=""
          {...props}
        >
          {children}
          <DialogClosePrimitive
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={closeLabel}
                className="absolute right-2 top-2 size-8 pointer-coarse:size-11"
              />
            }
          >
            <X className="size-4" aria-hidden="true" />
          </DialogClosePrimitive>
        </DialogContentPrimitive>
      </>
    );
  },
);
CenterDialogContent.displayName = "CenterDialogContent";

export function NavigationDialogContent({
  children,
  title,
  closeLabel,
  id,
}: {
  children: React.ReactNode;
  title: string;
  closeLabel: string;
  id?: string;
}): React.ReactElement {
  const contentRef = React.useRef<HTMLDivElement>(null);
  const { captureOpener, initialFocus, finalFocus } = useDialogOpenerFocus({
    defaultInitialFocus: "content",
    contentRef,
  });
  const attachRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      captureOpener(node);
      contentRef.current = node;
    },
    [captureOpener],
  );

  return (
    <>
      <DialogBackdropPrimitive
        render={renderOpenDiv}
        data-navigation-scrim=""
        className="fixed inset-0 z-50 m-0 size-full bg-overlay/60 lg:hidden"
      />
      <DialogContentPrimitive
        ref={attachRef}
        id={id}
        initialFocus={initialFocus}
        finalFocus={finalFocus}
        render={renderOpenDiv}
        data-navigation-panel=""
        data-lenis-prevent=""
        className="fixed inset-y-0 left-0 right-auto z-50 m-0 flex h-dvh w-80 max-w-full flex-col overflow-hidden border-r border-line bg-canvas pt-(--safe-area-top) pb-(--safe-area-bottom) shadow-overlay outline-none lg:hidden"
      >
        <DialogTitlePrimitive className="sr-only">{title}</DialogTitlePrimitive>
        <DialogClosePrimitive
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="absolute right-2 top-[calc(var(--safe-area-top)+0.5rem)] z-10 size-8"
              aria-label={closeLabel}
            />
          }
        >
          <X className="size-4" aria-hidden="true" />
        </DialogClosePrimitive>
        {children}
      </DialogContentPrimitive>
    </>
  );
}

export const CenterDialogHeader = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn(dialogChrome.header, className)} {...props} />
);
CenterDialogHeader.displayName = "CenterDialogHeader";

export const CenterDialogFooter = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn(dialogChrome.footer, className)} {...props} />
);
CenterDialogFooter.displayName = "CenterDialogFooter";

type CenterDialogTitleProps = Omit<
  React.ComponentPropsWithoutRef<typeof DialogTitlePrimitive>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
};

export const CenterDialogTitle = React.forwardRef<HTMLHeadingElement, CenterDialogTitleProps>(
  ({ className, ...props }, ref) => (
    <DialogTitlePrimitive ref={ref} className={cn(dialogChrome.title, className)} {...props} />
  ),
);
CenterDialogTitle.displayName = "CenterDialogTitle";

type CenterDialogDescriptionProps = Omit<
  React.ComponentPropsWithoutRef<typeof DialogDescriptionPrimitive>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
};

export const CenterDialogDescription = React.forwardRef<
  HTMLParagraphElement,
  CenterDialogDescriptionProps
>(({ className, ...props }, ref) => (
  <DialogDescriptionPrimitive
    ref={ref}
    className={cn(dialogChrome.description, className)}
    {...props}
  />
));
CenterDialogDescription.displayName = "CenterDialogDescription";
