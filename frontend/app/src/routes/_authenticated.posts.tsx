import { createFileRoute } from "@tanstack/react-router";

import { RouteErrorFallback as errorComponent } from "@/components/layout/frontend-error-boundary";

import Page from "@/app/(dashboard)/posts/page";

export const Route = createFileRoute("/_authenticated/posts")({
  errorComponent,
  component: Page,
});
