import { createFileRoute } from "@tanstack/react-router";

import { OperatorWorkspaceDetailPage } from "@/components/operator/operator-console";

function OperatorWorkspaceRoute() {
  const { workspaceId } = Route.useParams();
  return <OperatorWorkspaceDetailPage workspaceId={workspaceId} />;
}

export const Route = createFileRoute("/operator/workspaces/$workspaceId")({
  component: OperatorWorkspaceRoute,
});
