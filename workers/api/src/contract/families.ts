import { assetRoutes } from "./assets";
import { brandProfileRoutes } from "./brand-profiles";
import type { RouteFamily } from "./operation";
import { platformRoutes } from "./platforms";

export const routeFamilies: readonly RouteFamily[] = [
  brandProfileRoutes,
  assetRoutes,
  platformRoutes,
];
