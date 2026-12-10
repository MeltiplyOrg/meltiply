import { useEffect, useMemo, useRef, useState } from "react";
import { useWorkspace } from "@/context/workspace.context";
import { useSessionScope } from "@/hooks/use-session-scope";
import { usePost } from "@/lib/queries";

export function useComposerIdentity(initialPostId: string | undefined) {
  const { brandProfiles, selectedBrandProfileId: collectionProfileId } = useWorkspace();
  const scope = useSessionScope();
  const profileNames = useMemo(
    () => new Map(brandProfiles.map((profile) => [profile.id, profile.name])),
    [brandProfiles],
  );
  const [createdPostId, setCreatedPostId] = useState<string | null>(null);
  const postId = initialPostId ?? createdPostId;
  const [hydratedPostId, setHydratedPostId] = useState<string | null>(null);
  const [ownerProfileId, setOwnerProfileId] = useState<string | null>(() =>
    initialPostId === undefined ? collectionProfileId : null,
  );
  const [ownerWorkspaceId, setOwnerWorkspaceId] = useState(scope.workspaceId);
  const recoveryNamespaceRef = useRef("");
  const composerIdentityRef = useRef("");
  const postIdRef = useRef<string | null>(null);
  const composerIdentity = `${scope.workspaceId ?? "personal"}::${ownerProfileId ?? "all"}::${initialPostId ?? "new"}`;
  const recoveryNamespace = `${scope.workspaceId ?? "personal"}::${ownerProfileId ?? "all"}::${postId ?? "new"}`;
  useEffect(() => {
    recoveryNamespaceRef.current = recoveryNamespace;
    composerIdentityRef.current = composerIdentity;
    postIdRef.current = postId;
  }, [composerIdentity, postId, recoveryNamespace]);

  const postQuery = usePost(scope, postId ?? "", postId !== null);
  const candidateOwnerId =
    initialPostId !== undefined
      ? postQuery.data?.brand_profile_id
      : (collectionProfileId ?? brandProfiles[0]?.id);
  // A brand profile belongs to one workspace; repick under the new workspace after a switch.
  if (ownerWorkspaceId !== scope.workspaceId) {
    setOwnerWorkspaceId(scope.workspaceId);
    setOwnerProfileId(null);
  }
  if (ownerProfileId === null && candidateOwnerId) setOwnerProfileId(candidateOwnerId);

  return {
    profileNames,
    postId,
    setCreatedPostId,
    hydratedPostId,
    setHydratedPostId,
    ownerProfileId,
    composerIdentity,
    recoveryNamespace,
    recoveryNamespaceRef,
    composerIdentityRef,
    postIdRef,
    postQuery,
  };
}
