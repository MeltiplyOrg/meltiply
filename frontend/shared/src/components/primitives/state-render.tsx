import type * as React from "react";

export function renderOpenDiv(
  props: React.HTMLAttributes<HTMLDivElement>,
  state: { open: boolean },
) {
  return <div {...props} data-state={state.open ? "open" : "closed"} />;
}

export function renderPopupDiv(
  props: React.HTMLAttributes<HTMLDivElement>,
  state: { open: boolean },
) {
  return (
    <div
      {...props}
      data-state={state.open ? "open" : "closed"}
      aria-hidden={!state.open || undefined}
      inert={!state.open || undefined}
    />
  );
}

export function renderCheckedDiv(
  props: React.HTMLAttributes<HTMLDivElement>,
  state: { checked: boolean },
) {
  return <div {...props} data-state={state.checked ? "checked" : "unchecked"} />;
}
