import { queryOptions, type QueryClient } from "@tanstack/react-query";
import type { authClient } from "@/lib/auth-client";

export const authSessionQueryKey = ["auth", "session"] as const;

export type AuthSessionSnapshot = Awaited<ReturnType<typeof authClient.getSession>>;

export function authSessionQueryOptions() {
  return queryOptions({
    queryKey: authSessionQueryKey,
    queryFn: async () => (await import("@/lib/auth-client")).authClient.getSession(),
    staleTime: 30_000,
  });
}

export function ensureFreshAuthSession(queryClient: QueryClient) {
  if (queryClient.getQueryData(authSessionQueryKey) === null) {
    return queryClient.fetchQuery({ ...authSessionQueryOptions(), staleTime: 0 });
  }
  return queryClient.ensureQueryData(authSessionQueryOptions());
}

export function getAuthSessionSnapshot(queryClient: QueryClient): AuthSessionSnapshot {
  return queryClient.getQueryData<AuthSessionSnapshot>(authSessionQueryKey) ?? null;
}
