import type { SessionClaims } from "@meltiply/auth";
import type { WorkspaceRole } from "@meltiply/domain";

import type { DeploymentMode } from "./env";

export interface ResolvedActor {
  authUserId: string;
  deploymentMode?: DeploymentMode;
  claims: SessionClaims;
  displayName: string | null;
  email: string;
  isInstallationOwner: boolean;
  role: WorkspaceRole;
  userId: string;
  workspace: {
    id: string;
    name: string;
    slug: string;
  };
}
