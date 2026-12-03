import { useEffect } from "react";
import { useSessionScope } from "@/hooks/use-session-scope";
import { userFacingErrorMessage } from "@/lib/frontend-errors";
import { useI18n } from "@/lib/i18n";
import { useUpdatePost } from "@/lib/queries";
import { assetIdsOf } from "./attachment-state";
import type { AttachmentOwner, Attachments } from "./use-attachments";

export function useAttachmentOwnership({
  attachments: store,
  owner,
  postId,
  selectedProfileIds,
  setErrorMessage,
}: {
  attachments: Attachments;
  owner: AttachmentOwner;
  postId: string | null;
  selectedProfileIds: readonly string[];
  setErrorMessage: (message: string) => void;
}): void {
  const { language } = useI18n();
  const updatePost = useUpdatePost(useSessionScope());
  const { ownerProfileId, composerIdentityRef, markDirty } = owner;
  const {
    attachments,
    pendingOwnershipAssetIds,
    removedAssetIdsRef,
    ownershipSyncAttemptedRef,
    ownershipSyncRef,
  } = store;

  useEffect(() => {
    const assetIds = pendingOwnershipAssetIds;
    if (!postId || !assetIds || assetIds.length === 0) return;
    const profileId = ownerProfileId;
    if (profileId === null || !selectedProfileIds.includes(profileId)) return;
    const fresh = assetIds.filter(
      (assetId) =>
        !ownershipSyncAttemptedRef.current.has(assetId) && !removedAssetIdsRef.current.has(assetId),
    );
    if (fresh.length === 0) return;
    for (const assetId of fresh) ownershipSyncAttemptedRef.current.add(assetId);
    const identityAtStart = composerIdentityRef.current;
    const attachmentIds = assetIdsOf(attachments);
    const claimed = new Set(attachmentIds);
    for (const assetId of fresh) {
      if (claimed.has(assetId)) continue;
      attachmentIds.push(assetId);
      claimed.add(assetId);
    }
    const previousSync = ownershipSyncRef.current;
    ownershipSyncRef.current = (async () => {
      try {
        await previousSync;
        if (composerIdentityRef.current !== identityAtStart) return;
        await updatePost.mutateAsync({
          id: postId,
          input: { brand_profile_id: profileId, attachment_ids: attachmentIds },
        });
      } catch (error) {
        if (composerIdentityRef.current !== identityAtStart) return;
        markDirty();
        setErrorMessage(userFacingErrorMessage(error, language));
      }
    })();
  }, [
    attachments,
    composerIdentityRef,
    language,
    markDirty,
    ownerProfileId,
    ownershipSyncAttemptedRef,
    ownershipSyncRef,
    pendingOwnershipAssetIds,
    postId,
    removedAssetIdsRef,
    selectedProfileIds,
    setErrorMessage,
    updatePost,
  ]);
}
