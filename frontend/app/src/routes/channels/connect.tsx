import { createFileRoute } from "@tanstack/react-router";

import { RouteErrorFallback as errorComponent } from "@/components/layout/frontend-error-boundary";

import ChannelConnectPage from "@/app/channel-connect-route";
import { AuthBoundary } from "@/components/auth/auth-boundary";
import { RequireAuth } from "@/components/auth/auth-provider";

export const Route = createFileRoute("/channels/connect")({
  errorComponent,
  component: () => (
    <AuthBoundary>
      <RequireAuth>
        <ChannelConnectPage />
      </RequireAuth>
    </AuthBoundary>
  ),
});
