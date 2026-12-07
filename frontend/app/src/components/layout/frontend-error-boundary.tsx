import { Component, type ReactNode } from "react";
import { lazyRouteComponent } from "@tanstack/react-router";

import { Button } from "@meltiply/ui/button";

import { reportFrontendError } from "@/lib/frontend-telemetry";
import { useI18n } from "@/lib/i18n";

type FrontendErrorBoundaryProps = {
  children: ReactNode;
};

type FrontendErrorBoundaryState = {
  hasError: boolean;
};

export function FrontendErrorFallback(): React.ReactElement {
  const { t } = useI18n();

  return (
    <main className="flex min-h-screen items-center justify-center bg-canvas px-6 py-12">
      <section
        role="alert"
        aria-labelledby="frontend-error-heading"
        className="w-full max-w-lg rounded-card border border-line bg-surface p-8 shadow-card sm:p-10"
      >
        <h1
          id="frontend-error-heading"
          className="text-(length:--text-title) font-semibold leading-8 tracking-page-title text-ink"
        >
          {t("An error has occurred.")}
        </h1>
        <div className="mt-7 flex flex-col gap-3 sm:flex-row">
          <Button type="button" size="lg" onClick={() => window.location.reload()}>
            {t("Reload workspace")}
          </Button>
          <Button asChild variant="outline" size="lg">
            <a href="/">{t("Return to overview")}</a>
          </Button>
        </div>
      </section>
    </main>
  );
}

export const RouteErrorFallback = lazyRouteComponent(() => import("./route-error"));

export class FrontendErrorBoundary extends Component<
  FrontendErrorBoundaryProps,
  FrontendErrorBoundaryState
> {
  state: FrontendErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): FrontendErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: unknown): void {
    reportFrontendError(error, "react-render");
  }

  render(): ReactNode {
    return this.state.hasError ? <FrontendErrorFallback /> : this.props.children;
  }
}
