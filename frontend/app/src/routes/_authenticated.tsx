import { createFileRoute } from "@tanstack/react-router";

import { RouteErrorFallback as errorComponent } from "@/components/layout/frontend-error-boundary";
import { ApiError } from "@/lib/api";
import { ensureFreshAuthSession } from "@/lib/auth-session";
import { reportFrontendError } from "@/lib/frontend-telemetry";
import { redirectToSignIn } from "@/lib/redirects";
import {
  brandProfilesQueryOptions,
  currentUserQueryOptions,
  platformsQueryOptions,
} from "@/lib/queries";
import { AuthenticatedShell } from "@/app/authenticated-shell";

const workspaceScope = { isSignedIn: true, workspaceId: null, brandProfileId: null } as const;

function reportCurrentUserPrefetchError(error: Error): void {
  // ApiError already reports itself; record anything else (e.g. a network failure).
  if (!(error instanceof ApiError)) {
    reportFrontendError(error, "authenticated-current-user-prefetch");
  }
}

export const Route = createFileRoute("/_authenticated")({
  beforeLoad: async ({ context, location }) => {
    const sessionPromise = ensureFreshAuthSession(context.queryClient);
    const currentUserPromise = context.queryClient.ensureQueryData(
      currentUserQueryOptions(workspaceScope),
    );
    void currentUserPromise.catch(reportCurrentUserPrefetchError);
    const session = await sessionPromise;
    if (session?.user) return;
    redirectToSignIn(`${location.pathname}${location.searchStr}${location.hash}`);
  },
  loader: async ({ context }) => {
    void context.queryClient.prefetchQuery(brandProfilesQueryOptions(workspaceScope));
    void context.queryClient.prefetchQuery(
      platformsQueryOptions(workspaceScope, { brandProfileId: null }),
    );
    await context.queryClient.ensureQueryData(currentUserQueryOptions(workspaceScope));
  },
  errorComponent,
  component: AuthenticatedShell,
});
