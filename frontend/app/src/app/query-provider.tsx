import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { lazy, Suspense } from "react";

import { RuntimeStatus } from "@/components/layout/runtime-status";
import { isDevMode } from "@/lib/env";

const DevBoxClientBridge = isDevMode()
  ? lazy(async () => {
      const { DevBoxClientBridge } = await import("@/components/devbox/dev-box");
      return { default: DevBoxClientBridge };
    })
  : null;

export function AppQueryProvider({
  client,
  children,
}: {
  client: QueryClient;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <QueryClientProvider client={client}>
      <RuntimeStatus />
      {DevBoxClientBridge && (
        <Suspense fallback={null}>
          <DevBoxClientBridge />
        </Suspense>
      )}
      {children}
    </QueryClientProvider>
  );
}
