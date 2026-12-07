import { createFileRoute, redirect } from "@tanstack/react-router";

import { RouteErrorFallback as errorComponent } from "@/components/layout/frontend-error-boundary";
import { authSessionQueryOptions } from "@/lib/auth-session";
import {
  brandProfilesQueryOptions,
  currentUserQueryOptions,
  platformsQueryOptions,
} from "@/lib/queries";
import { AuthenticatedShell } from "@/app/authenticated-shell";

const workspaceScope = { isSignedIn: true, workspaceId: null, brandProfileId: null } as const;

export const Route = createFileRoute("/_authenticated")({
  beforeLoad: async ({ context, location }) => {
    const session = await context.queryClient.ensureQueryData(authSessionQueryOptions());
    if (session?.user) return;
    throw redirect({
      to: "/sign-in",
      replace: true,
      search: { redirect: `${location.pathname}${location.searchStr}${location.hash}` },
    });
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
