import { createFileRoute } from "@tanstack/react-router";

import { RouteErrorFallback as errorComponent } from "@/components/layout/frontend-error-boundary";

import InvitationAcceptRoute from "@/app/invitation-accept-route";

export const Route = createFileRoute("/invitations/accept")({
  errorComponent,
  component: InvitationAcceptRoute,
});
