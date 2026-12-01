import { createFileRoute } from "@tanstack/react-router";

import ChannelConnectPage from "@/app/channel-connect-route";
import { AuthBoundary } from "@/components/auth/auth-boundary";
import { RequireAuth } from "@/components/auth/auth-provider";

export const Route = createFileRoute("/channels/connect")({
  component: () => (
    <AuthBoundary>
      <RequireAuth>
        <ChannelConnectPage />
      </RequireAuth>
    </AuthBoundary>
  ),
});
