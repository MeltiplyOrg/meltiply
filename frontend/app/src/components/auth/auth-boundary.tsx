import React from "react";

import { AppAuthProvider, useMeltiplyAuth } from "./auth-provider";
import { ImpersonationBanner } from "./impersonation-banner";
import { WorkspaceLoadingSkeleton } from "@/components/layout/workspace-loading-skeleton";

export interface AuthBoundaryProps {
  children: React.ReactNode;
}

function AuthBoundaryContent({ children }: { children: React.ReactNode }): React.ReactElement {
  const { impersonating, isLoaded, user } = useMeltiplyAuth();

  if (!isLoaded) {
    return <WorkspaceLoadingSkeleton />;
  }

  if (!impersonating || !user) return <>{children}</>;

  return (
    <div className="flex h-dvh flex-col">
      <ImpersonationBanner email={user.email} />
      <div className="min-h-0 flex-1 overflow-auto *:h-full">{children}</div>
    </div>
  );
}

export function AuthBoundary({ children }: AuthBoundaryProps): React.ReactElement {
  return (
    <AppAuthProvider>
      <AuthBoundaryContent>{children}</AuthBoundaryContent>
    </AppAuthProvider>
  );
}
