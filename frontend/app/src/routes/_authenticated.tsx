import { createFileRoute } from "@tanstack/react-router";

import { RouteErrorFallback as errorComponent } from "@/components/layout/frontend-error-boundary";

import { AuthenticatedShell } from "@/app/authenticated-shell";

export const Route = createFileRoute("/_authenticated")({
  errorComponent,
  component: AuthenticatedShell,
});
