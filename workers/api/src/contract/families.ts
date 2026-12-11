import { analyticsRoutes } from "./analytics";
import { assetRoutes } from "./assets";
import { brandProfileRoutes } from "./brand-profiles";
import { calendarRoutes, distributionRoutes } from "./distributions";
import { inboxRoutes } from "./inbox";
import { installationRoutes } from "./installation";
import { impersonationRoutes } from "./impersonation";
import { onboardingRoutes } from "./onboarding";
import { operatorManagementRoutes } from "./operator-management";
import type { RouteFamily } from "./operation";
import { preferencesRoutes } from "./preferences";
import { queueRoutes } from "./queues";
import { reportingRoutes } from "./reporting";
import { platformRoutes } from "./platforms";
import { postRoutes } from "./posts";
import { workspaceRoutes } from "./workspaces";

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
  workspaceRoutes,
  installationRoutes,
  onboardingRoutes,
  reportingRoutes,
  operatorManagementRoutes,
  impersonationRoutes,
];
