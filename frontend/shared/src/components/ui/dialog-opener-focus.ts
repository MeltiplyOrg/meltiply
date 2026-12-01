import * as React from "react";
import type { DialogFinalFocus, DialogInitialFocus } from "@ui-sdk/react/dialog";

export type DialogAutoFocusEventHandler = (event: Event) => void;

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  'button:not([disabled]):not([aria-disabled="true"])',
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  "iframe",
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]:not([tabindex="-1"])',
].join(",");

function findAutoFocusTarget(
  container: HTMLElement | null,
  preferClose: boolean,
): HTMLElement | null {
  if (!container) return null;
  const autofocus = container.querySelector<HTMLElement>("[autofocus]");
  if (autofocus) return autofocus;
  if (preferClose) {
    const close = container.querySelector<HTMLElement>(
      '[data-slot="alert-dialog-close"]:not([disabled]):not([aria-disabled="true"])',
    );
    if (close) return close;
  }
  return container.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ?? container;
}

function isFocusResolver(value: DialogInitialFocus): value is () => HTMLElement | null | undefined {
  return typeof value === "function";
}

function resolveRequestedInitialFocus(
  requested: DialogInitialFocus,
  content: HTMLElement | null,
  preferClose: boolean,
): HTMLElement | null {
  if (isFocusResolver(requested)) return requested() ?? null;
  if (requested instanceof HTMLElement) return requested;
  if (requested === "content") return content;
  if (requested === "none") return null;
  if (requested === "auto") return findAutoFocusTarget(content, preferClose);
  return content?.querySelector<HTMLElement>(requested) ?? content;
}

export function useDialogOpenerFocus({
  defaultInitialFocus = "auto",
  preferCloseOnAuto = false,
  initialFocus,
  finalFocus,
  onOpenAutoFocus,
  onCloseAutoFocus,
  contentRef,
}: {
  defaultInitialFocus?: DialogInitialFocus;
  preferCloseOnAuto?: boolean;
  initialFocus?: DialogInitialFocus;
  finalFocus?: DialogFinalFocus;
  onOpenAutoFocus?: DialogAutoFocusEventHandler;
  onCloseAutoFocus?: DialogAutoFocusEventHandler;
  contentRef: React.RefObject<HTMLElement | null>;
}) {
  const openerRef = React.useRef<HTMLElement | null>(null);
  const onOpenAutoFocusRef = React.useRef(onOpenAutoFocus);
  const onCloseAutoFocusRef = React.useRef(onCloseAutoFocus);
  React.useLayoutEffect(() => {
    onOpenAutoFocusRef.current = onOpenAutoFocus;
    onCloseAutoFocusRef.current = onCloseAutoFocus;
  });
  const hasOpenAutoFocus = onOpenAutoFocus !== undefined;

  const captureOpener = React.useCallback((node: HTMLElement | null) => {
    if (!node) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && !node.contains(active)) {
      openerRef.current = active;
    }
  }, []);

  const resolvedInitialFocus = React.useMemo<DialogInitialFocus>(() => {
    const requested = initialFocus ?? defaultInitialFocus;
    if (!hasOpenAutoFocus) return requested;

    return () => {
      const event = new Event("dialog.openAutoFocus", { cancelable: true });
      onOpenAutoFocusRef.current?.(event);
      if (event.defaultPrevented) {
        const directed = document.activeElement;
        return directed instanceof HTMLElement && directed !== document.body
          ? directed
          : contentRef.current;
      }
      return resolveRequestedInitialFocus(requested, contentRef.current, preferCloseOnAuto);
    };
  }, [contentRef, defaultInitialFocus, hasOpenAutoFocus, initialFocus, preferCloseOnAuto]);

  const resolvedFinalFocus = React.useMemo<DialogFinalFocus>(() => {
    if (finalFocus !== undefined) return finalFocus;
    return () => {
      const opener = openerRef.current;
      openerRef.current = null;
      if (onCloseAutoFocusRef.current) {
        const event = new Event("dialog.closeAutoFocus", { cancelable: true });
        onCloseAutoFocusRef.current(event);
        if (event.defaultPrevented) {
          const directed = document.activeElement;
          return directed instanceof HTMLElement && directed !== document.body ? directed : null;
        }
      }
      if (opener?.isConnected) {
        opener.focus({ preventScroll: true });
        return null;
      }
      return undefined;
    };
  }, [finalFocus]);

  return {
    captureOpener,
    initialFocus: resolvedInitialFocus,
    finalFocus: resolvedFinalFocus,
  };
}
