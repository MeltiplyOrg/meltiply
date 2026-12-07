import { createFileRoute } from "@tanstack/react-router";

import { RouteErrorFallback as errorComponent } from "@/components/layout/frontend-error-boundary";

import Page from "@/app/(dashboard)/queues/page";

export const Route = createFileRoute("/_authenticated/queues")({
  errorComponent,
  component: Page,
});
