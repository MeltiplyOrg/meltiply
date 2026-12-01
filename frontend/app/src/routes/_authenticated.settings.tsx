import { createFileRoute } from "@tanstack/react-router";

import WorkspaceSettings from "@/components/layout/workspace-settings";

export const Route = createFileRoute("/_authenticated/settings")({
  component: WorkspaceSettings,
});
