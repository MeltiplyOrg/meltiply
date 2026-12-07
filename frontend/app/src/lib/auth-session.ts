import { queryOptions } from "@tanstack/react-query";

export const authSessionQueryKey = ["auth", "session"] as const;

export function authSessionQueryOptions() {
  return queryOptions({
    queryKey: authSessionQueryKey,
    queryFn: async () => (await import("@/lib/auth-client")).authClient.getSession(),
    staleTime: 30_000,
  });
}
