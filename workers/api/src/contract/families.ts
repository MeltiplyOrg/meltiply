import { assetRoutes } from "./assets";
import { brandProfileRoutes } from "./brand-profiles";
import type { RouteFamily } from "./operation";

export const routeFamilies: readonly RouteFamily[] = [brandProfileRoutes, assetRoutes];
