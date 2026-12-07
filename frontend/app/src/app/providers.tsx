import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { useMeltiplyAuth } from "@/components/auth/auth-provider";
import { reportFrontendError } from "@/lib/frontend-telemetry";
import { authRefreshRequestEvent, dispatchRuntimeStatus } from "@/lib/runtime-events";

export { reportQueryError, transportStatus } from "@/app/query-error";

type AppProvidersProps = {
  children: React.ReactNode;
};

function AuthRefreshBridge(): null {
  const { refreshSession } = useMeltiplyAuth();
  const queryClient = useQueryClient();
  const inFlight = useRef<Promise<void> | null>(null);
  const lastAttemptAt = useRef(0);

  useEffect(() => {
    const onRefreshRequest = (event: Event) => {
      const error = event instanceof CustomEvent ? (event.detail as unknown) : undefined;
      if (inFlight.current) return;
      if (Date.now() - lastAttemptAt.current < 10_000) {
        dispatchRuntimeStatus({
          kind: "auth-expired",
          message: "Sign in again to continue.",
        });
        reportFrontendError(error, "auth-refresh-throttled");
        return;
      }

      lastAttemptAt.current = Date.now();
      inFlight.current = (async () => {
        try {
          await refreshSession();
          await new Promise<void>((resolve) => {
            window.setTimeout(resolve, 0);
          });
          await queryClient.invalidateQueries({ type: "active" });
          dispatchRuntimeStatus(null);
        } catch (refreshError) {
          reportFrontendError(refreshError, "auth-refresh");
          dispatchRuntimeStatus({
            kind: "auth-expired",
            message: "Sign in again to continue.",
          });
        } finally {
          inFlight.current = null;
        }
      })();
    };

    window.addEventListener(authRefreshRequestEvent, onRefreshRequest);
    return () => window.removeEventListener(authRefreshRequestEvent, onRefreshRequest);
  }, [refreshSession, queryClient]);

  return null;
}

export function AppProviders({ children }: AppProvidersProps): React.ReactElement {
  return (
    <>
      <AuthRefreshBridge />
      {children}
    </>
  );
}
