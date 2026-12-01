import * as React from "react";

const LEGACY_RADIX_DIALOG_SELECTOR =
  "[data-side-dialog]:not([data-slot]), [data-dialog-surface]:not([data-slot]), [data-navigation-panel]:not([data-slot])";

export function useLegacyDialogEscapeBridge(
  contentRef: React.RefObject<HTMLElement | null>,
  controller: {
    close: (options: { reason: "escape-key"; event: KeyboardEvent }) => boolean;
    focus: () => void;
  } | null,
): void {
  React.useEffect(() => {
    if (!controller) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      const content = contentRef.current;
      if (!content || !content.hasAttribute("data-open")) return;
      if (!content.closest(LEGACY_RADIX_DIALOG_SELECTOR)) return;
      if (event.target instanceof Node && !content.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      if (controller.close({ reason: "escape-key", event })) {
        controller.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [controller, contentRef]);
}
