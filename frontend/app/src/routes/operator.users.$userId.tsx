import { createFileRoute } from "@tanstack/react-router";

import { OperatorUserDetailPage } from "@/components/operator/operator-console";

function OperatorUserRoute() {
  const { userId } = Route.useParams();
  return <OperatorUserDetailPage userId={userId} />;
}

export const Route = createFileRoute("/operator/users/$userId")({
  component: OperatorUserRoute,
});
