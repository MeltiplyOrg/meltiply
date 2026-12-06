import { assetRoutes } from "./assets";
import { brandProfileRoutes } from "./brand-profiles";
import { calendarRoutes, distributionRoutes } from "./distributions";
import type { RouteFamily } from "./operation";
import { platformRoutes } from "./platforms";
import { postRoutes } from "./posts";

export const routeFamilies: readonly RouteFamily[] = [
  brandProfileRoutes,
  assetRoutes,
  platformRoutes,
  postRoutes,
  distributionRoutes,
  calendarRoutes,
];
