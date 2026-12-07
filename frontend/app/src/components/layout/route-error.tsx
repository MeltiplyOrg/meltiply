import { useContext, useEffect } from "react";

import { Link, useRouter, type ErrorComponentProps } from "@tanstack/react-router";
import { Button } from "@meltiply/ui/button";

import { reportFrontendError } from "@/lib/frontend-telemetry";
import { TranslationContext } from "@/lib/translation-context";

export default function RouteErrorFallback({
  error,
  reset,
}: ErrorComponentProps): React.ReactElement {
  const t = useContext(TranslationContext);
  const router = useRouter();

  useEffect(() => {
    reportFrontendError(error, "route-error");
  }, [error]);

  return (
    <div className="flex min-h-full flex-1 items-center justify-center bg-surface px-6 py-12">
      <section
        role="alert"
        aria-labelledby="route-error-heading"
        className="w-full max-w-lg rounded-card border border-line bg-surface p-8 shadow-card sm:p-10"
      >
        <h1
          id="route-error-heading"
          className="text-(length:--text-title) font-semibold leading-8 tracking-page-title text-ink"
        >
          {t("An error has occurred.")}
        </h1>
        <div className="mt-7 flex flex-col gap-3 sm:flex-row">
          <Button
            type="button"
            size="lg"
            onClick={() => {
              reset();
              void router.invalidate();
            }}
          >
            {t("Try again")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="lg"
            onClick={() => window.location.reload()}
          >
            {t("Reload workspace")}
          </Button>
          <Button asChild variant="outline" size="lg">
            <Link to="/">{t("Return to overview")}</Link>
          </Button>
        </div>
      </section>
    </div>
  );
}
