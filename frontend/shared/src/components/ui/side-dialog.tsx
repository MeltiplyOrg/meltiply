import * as React from "react";
import {
  Dialog as DialogRoot,
  DialogClose as DialogClosePrimitive,
  DialogContent as DialogContentPrimitive,
  DialogDescription as DialogDescriptionPrimitive,
  DialogTitle as DialogTitlePrimitive,
} from "@ui-sdk/react/dialog";
import { X } from "lucide-react";
import { Button } from "./button";
import { useDialogOpenerFocus } from "./dialog-opener-focus";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./tooltip";
import { cn } from "@meltiply/ui/utils";

const BLOCKED_DISMISS_REASONS = new Set<string>(["outside-press", "focus-out"]);

export interface SideDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  breadcrumb?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  bodyClassName?: string;
  className?: string;
  closeLabel?: string;
}

export function SideDialog({
  open,
  onOpenChange,
  title,
  description,
  breadcrumb,
  actions,
  children,
  bodyClassName,
  className,
  closeLabel = "Close",
}: SideDialogProps): React.ReactElement {
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const focusProps = useDialogOpenerFocus({
    defaultInitialFocus: "content",
    contentRef,
  });
  const attachRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      focusProps.captureOpener(node);
      contentRef.current = node;
    },
    [focusProps],
  );
  const hasDescription = description !== undefined && description !== null && description !== false;
  const hasBreadcrumb = breadcrumb !== undefined && breadcrumb !== null;

  return (
    <DialogRoot
      open={open}
      modal={false}
      closeOnOutsidePress={false}
      onOpenChange={(next, details) => {
        if (!next && BLOCKED_DISMISS_REASONS.has(details.reason)) {
          details.cancel();
          return;
        }
        onOpenChange(next);
      }}
    >
      <DialogContentPrimitive
        ref={attachRef}
        data-side-dialog=""
        initialFocus={focusProps.initialFocus}
        finalFocus={focusProps.finalFocus}
        render={(contentProps, state) => (
          <div {...contentProps} data-state={state.open ? "open" : "closed"} />
        )}
        className={cn(
          "fixed inset-y-0 right-0 left-auto z-50 m-0 flex h-dvh w-full min-w-0 flex-col overflow-hidden border-l border-line bg-surface pt-(--safe-area-top) shadow-overlay outline-none sm:max-w-155",
          className,
        )}
      >
        <TooltipProvider>
          <header className="flex min-h-11.5 shrink-0 flex-wrap items-center gap-1 border-b border-line py-1 pl-4 pr-2.5">
            <div className="min-w-0 flex-1 truncate text-(length:--font-size-control) text-ink-2">
              <DialogTitlePrimitive
                className={
                  hasBreadcrumb
                    ? "sr-only"
                    : "text-(length:--font-size-control) font-medium text-ink"
                }
              >
                {title}
              </DialogTitlePrimitive>
              {hasBreadcrumb && breadcrumb}
              {hasDescription && (
                <DialogDescriptionPrimitive className="sr-only">
                  {description}
                </DialogDescriptionPrimitive>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">{actions}</div>
            <Tooltip>
              <TooltipTrigger asChild>
                <DialogClosePrimitive
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-7 shrink-0"
                      aria-label={closeLabel}
                    />
                  }
                >
                  <X className="size-4" aria-hidden="true" />
                </DialogClosePrimitive>
              </TooltipTrigger>
              <TooltipContent>
                {closeLabel}
                <kbd className="ml-2 text-tooltip-muted">Esc</kbd>
              </TooltipContent>
            </Tooltip>
          </header>
        </TooltipProvider>
        <div
          data-lenis-prevent=""
          data-side-dialog-body=""
          className={cn(
            "min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-(--safe-content-bottom) pt-4 sm:px-6 sm:pb-8 sm:pt-5",
            bodyClassName,
          )}
        >
          {children}
        </div>
      </DialogContentPrimitive>
    </DialogRoot>
  );
}
