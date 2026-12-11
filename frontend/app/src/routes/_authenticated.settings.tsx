import { createFileRoute, Outlet, useMatches } from "@tanstack/react-router";

import { RouteErrorFallback as errorComponent } from "@/components/layout/frontend-error-boundary";

import WorkspaceSettings from "@/components/layout/workspace-settings";

function SettingsRouteComponent() {
  const matches = useMatches();
  const isBillingRoute = matches.some(
    (match) => match.routeId === "/_authenticated/settings/billing",
  );
  return isBillingRoute ? <Outlet /> : <WorkspaceSettings />;
}

export const Route = createFileRoute("/_authenticated/settings")({
  errorComponent,
  component: SettingsRouteComponent,
});
