import type React from "react";
import type { LucideIcon } from "lucide-react";
import { PlatformIcon } from "@/components/primitives/platform-icon";
import { cn } from "@meltiply/ui/utils";

export interface ComposerSectionProps {
  icon?: LucideIcon;
  provider?: string;
  title: string;
  action?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}

export function ComposerSection({
  icon: Icon,
  provider,
  title,
  action,
  className,
  children,
}: ComposerSectionProps): React.ReactElement {
  return (
    <section className={cn("flex min-w-0 shrink-0 flex-col gap-3", className)}>
      <header className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {provider ? (
            <PlatformIcon provider={provider} className="size-4 shrink-0" />
          ) : Icon ? (
            <Icon className="size-3.5 shrink-0 text-ink-3" aria-hidden="true" />
          ) : null}
          <h3 className="min-w-0 truncate text-(length:--font-size-ui) font-semibold text-ink">
            {title}
          </h3>
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}
