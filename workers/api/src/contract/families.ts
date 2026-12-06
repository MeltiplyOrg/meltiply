import { analyticsRoutes } from "./analytics";
import { assetRoutes } from "./assets";
import { brandProfileRoutes } from "./brand-profiles";
import { calendarRoutes, distributionRoutes } from "./distributions";
import { inboxRoutes } from "./inbox";
import type { RouteFamily } from "./operation";
import { preferencesRoutes } from "./preferences";
import { queueRoutes } from "./queues";
import { platformRoutes } from "./platforms";
import { postRoutes } from "./posts";

export const routeFamilies: readonly RouteFamily[] = [
  brandProfileRoutes,
  assetRoutes,
  platformRoutes,
  postRoutes,
  distributionRoutes,
  calendarRoutes,
  analyticsRoutes,
  inboxRoutes,
  preferencesRoutes,
  queueRoutes,
];
