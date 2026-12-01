import { createFileRoute } from "@tanstack/react-router";

import InvitationAcceptRoute from "@/app/invitation-accept-route";

export const Route = createFileRoute("/invitations/accept")({
  component: InvitationAcceptRoute,
});
