import type { WorkspaceView } from "@/lib/navigation";

import { reportFrontendError } from "./frontend-telemetry";

const dashboardRouteImports = {
  posts: () => import("@/app/(dashboard)/posts/page"),
  analytics: () => import("@/app/(dashboard)/analytics/page"),
  channels: () => import("@/app/(dashboard)/channels/page"),
  queues: () => import("@/app/(dashboard)/queues/page"),
  settings: () => import("@/components/layout/workspace-settings"),
};

export function preloadDashboardRoute(view: WorkspaceView): void {
  void (async () => {
    try {
      await dashboardRouteImports[view]();
    } catch (error) {
      reportFrontendError(error, "route-preload");
    }
  })();
}
