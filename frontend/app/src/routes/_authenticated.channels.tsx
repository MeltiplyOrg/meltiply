import { createFileRoute } from "@tanstack/react-router";

import { RouteErrorFallback as errorComponent } from "@/components/layout/frontend-error-boundary";

import Page from "@/app/(dashboard)/channels/page";

export const Route = createFileRoute("/_authenticated/channels")({
  errorComponent,
  component: Page,
});
