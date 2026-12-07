import { queryOptions, type QueryClient } from "@tanstack/react-query";
import type { authClient } from "@/lib/auth-client";

export const authSessionQueryKey = ["auth", "session"] as const;

export type AuthSessionSnapshot = Awaited<ReturnType<typeof authClient.getSession>>;

const lastAuthPrincipals = new WeakMap<QueryClient, string | null>();

function authPrincipal(session: AuthSessionSnapshot): string | null {
  return session?.user?.id ?? null;
}

export function resetQueryCacheForSession(queryClient: QueryClient, session: AuthSessionSnapshot) {
  void queryClient.cancelQueries();
  queryClient.clear();
  queryClient.setQueryData(authSessionQueryKey, session);
  lastAuthPrincipals.set(queryClient, authPrincipal(session));
}

export function clearQueryCacheForCredentialTransition(queryClient: QueryClient) {
  void queryClient.cancelQueries();
  queryClient.clear();
  lastAuthPrincipals.delete(queryClient);
}

export function reconcileAuthSessionPrincipal(
  queryClient: QueryClient,
  session: AuthSessionSnapshot,
): boolean {
  const previous = lastAuthPrincipals.get(queryClient) ?? null;
  const next = authPrincipal(session);
  const changed = previous !== null && previous !== next;
  if (changed) resetQueryCacheForSession(queryClient, session);
  else lastAuthPrincipals.set(queryClient, next);
  return changed;
}

export function clearAuthSessionPrincipal(queryClient: QueryClient): boolean {
  const hadPrincipal = (lastAuthPrincipals.get(queryClient) ?? null) !== null;
  if (hadPrincipal) resetQueryCacheForSession(queryClient, null);
  else lastAuthPrincipals.set(queryClient, null);
  return hadPrincipal;
}

export function authSessionQueryOptions() {
  return queryOptions({
    queryKey: authSessionQueryKey,
    queryFn: async () => (await import("@/lib/auth-client")).authClient.getSession(),
    staleTime: 30_000,
  });
}

export async function ensureFreshAuthSession(queryClient: QueryClient) {
  const session =
    queryClient.getQueryData(authSessionQueryKey) === null
      ? await queryClient.fetchQuery({ ...authSessionQueryOptions(), staleTime: 0 })
      : await queryClient.ensureQueryData(authSessionQueryOptions());
  reconcileAuthSessionPrincipal(queryClient, session);
  return session;
}

export function getAuthSessionSnapshot(queryClient: QueryClient): AuthSessionSnapshot {
  return queryClient.getQueryData<AuthSessionSnapshot>(authSessionQueryKey) ?? null;
}
