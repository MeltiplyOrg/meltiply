import { createFileRoute } from "@tanstack/react-router";

import { RouteErrorFallback as errorComponent } from "@/components/layout/frontend-error-boundary";

import WorkspaceSettings from "@/components/layout/workspace-settings";

export const Route = createFileRoute("/_authenticated/settings")({
  errorComponent,
  component: WorkspaceSettings,
});
