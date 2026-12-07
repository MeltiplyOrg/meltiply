import { QueryCache, QueryClient } from "@tanstack/react-query";

import { reportQueryError } from "@/app/query-error";
import { privateCacheRetentionMs, queryRetryDelay, shouldRetryQuery } from "@/lib/query-defaults";
import { dispatchRuntimeStatus } from "@/lib/runtime-events";

export function createAppQueryClient(): QueryClient {
  return new QueryClient({
    queryCache: new QueryCache({
      onError: reportQueryError,
      onSuccess: () => {
        if (navigator.onLine) dispatchRuntimeStatus(null);
      },
    }),
    defaultOptions: {
      mutations: { retry: false },
      queries: {
        refetchOnReconnect: true,
        refetchOnWindowFocus: true,
        retry: shouldRetryQuery,
        retryDelay: queryRetryDelay,
        staleTime: 60_000,
        gcTime: privateCacheRetentionMs,
      },
    },
  });
}
