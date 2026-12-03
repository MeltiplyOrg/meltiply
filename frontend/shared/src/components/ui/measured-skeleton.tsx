import type * as React from "react";
import { Skeleton, SkulletProvider } from "skullet/react";

const theme = {
  light: { base: "var(--muted)", highlight: "var(--hover)" },
  radius: "var(--radius-chip)",
  animation: "pulse",
  speed: "slow",
  text: { top: "cap-height", bottom: "descender" },
} as const;

// skullet stores a copy of any content it reveals in localStorage, titles and ARIA labels
// included, so this owner only ever draws the loading state and never wraps loaded content.
export function MeasuredSkeleton({ label, sample }: { label: string; sample: React.ReactNode }) {
  return (
    <SkulletProvider theme={theme} mode="light">
      <span role="status" className="sr-only">
        {label}
      </span>
      <div data-measured-skeleton={label}>
        <Skeleton loading>{sample}</Skeleton>
      </div>
    </SkulletProvider>
  );
}
