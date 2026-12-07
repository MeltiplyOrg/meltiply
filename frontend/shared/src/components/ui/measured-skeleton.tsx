import type * as React from "react";
import { Skeleton, SkulletProvider } from "skullet/react";

const theme = {
  light: { base: "var(--muted)", highlight: "var(--hover)" },
  radius: "var(--radius-chip)",
  animation: "pulse",
  speed: "slow",
  text: { top: "cap-height", bottom: "descender" },
} as const;

const stretch = "[&_:is([skullet-reveal],[skullet-pane],[skullet-loading],[skullet-ghost])]:h-full";

const layouts = {
  flow: undefined,
  fill: `min-h-0 flex-1 overflow-hidden ${stretch}`,
  overlay: `pointer-events-none absolute inset-0 ${stretch}`,
} as const;

// skullet stores a copy of any content it reveals in localStorage, titles and ARIA labels
// included, so this owner only ever draws the loading state and never wraps loaded content.
export function MeasuredSkeleton({
  label,
  sample,
  layout = "flow",
  announce = true,
}: {
  label: string;
  sample: React.ReactNode;
  layout?: keyof typeof layouts;
  announce?: boolean;
}) {
  return (
    <SkulletProvider theme={theme} mode="light">
      {announce && (
        <span role="status" className="sr-only">
          {label}
        </span>
      )}
      <div data-measured-skeleton={label} className={layouts[layout]}>
        <Skeleton loading>{sample}</Skeleton>
      </div>
    </SkulletProvider>
  );
}
