import { createFileRoute } from "@tanstack/react-router";

import { RouteErrorFallback as errorComponent } from "@/components/layout/frontend-error-boundary";

import ImpersonateRoute from "@/app/impersonate-route";

export const Route = createFileRoute("/impersonate")({
  errorComponent,
  component: ImpersonateRoute,
});
