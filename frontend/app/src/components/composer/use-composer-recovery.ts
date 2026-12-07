import { useEffect, useState } from "react";
import { hasCookieConsent, subscribeCookieConsent } from "@meltiply/ui/cookie-consent";
import { restoredAttachmentRows } from "./attachment-state";
import {
  readRecovery,
  recoveredAttachmentOverrides,
  recoveredProfileCopies,
  recoveryRecord,
  writeRecovery,
} from "./composer-recovery";
import type { ComposerState } from "./use-composer-state";

function useFunctionalConsent(): boolean {
  const [functionalConsent, setFunctionalConsent] = useState(() => hasCookieConsent("functional"));
  useEffect(
    () =>
      subscribeCookieConsent(() => {
        setFunctionalConsent(hasCookieConsent("functional"));
      }),
    [],
  );
  return functionalConsent;
}

function useRecoveryWriter(
  state: ComposerState,
  functionalConsent: boolean,
  readNamespace: string | null,
): void {
  const { postId, recoveryNamespace, recoveryNamespaceRef } = state.identity;
  const { dirtyRef } = state.status;
  const { sharedContent, channelOverrides } = state.content;
  const { selectedProfileIds, selectedChannelIds } = state.targets;
  const { scheduleDate } = state.schedule;
  const { attachments, attachmentOverrides, removedAssetIdsRef } = state.attachments;
  const { profileCopiesRef, profileProgress } = state.outcome;

  useEffect(() => {
    if (!functionalConsent || readNamespace !== recoveryNamespace) return;
    if (postId && !dirtyRef.current) return;
    writeRecovery(
      recoveryNamespaceRef.current,
      recoveryRecord(
        {
          attachmentOverrides,
          attachments,
          channelOverrides,
          removedAssetIds: removedAssetIdsRef.current,
          scheduleDate,
          sharedContent,
          profileIds: selectedProfileIds,
          selectedChannelIds,
          profileCopies: profileCopiesRef.current,
        },
        postId,
      ),
    );
  }, [
    attachmentOverrides,
    attachments,
    channelOverrides,
    dirtyRef,
    functionalConsent,
    postId,
    profileCopiesRef,
    profileProgress,
    readNamespace,
    recoveryNamespace,
    recoveryNamespaceRef,
    removedAssetIdsRef,
    scheduleDate,
    selectedChannelIds,
    selectedProfileIds,
    sharedContent,
  ]);
}

export function useComposerRecovery(state: ComposerState) {
  const functionalConsent = useFunctionalConsent();
  const [readNamespace, setReadNamespace] = useState<string | null>(null);
  useRecoveryWriter(state, functionalConsent, readNamespace);

  const { postId, hydratedPostId, recoveryNamespace, recoveryNamespaceRef } = state.identity;
  const post = state.identity.postQuery.data;
  const { markDirty } = state.status;
  const { setSharedContent, setChannelOverrides } = state.content;
  const { setSelectedProfileIds, setSelectedChannelIds } = state.targets;
  const { setScheduleDate } = state.schedule;
  const { setAttachments, setAttachmentOverrides, removedAssetIdsRef } = state.attachments;
  const { profileCopiesRef } = state.outcome;

  useEffect(() => {
    if (!functionalConsent || readNamespace === recoveryNamespace) return;
    if (postId && (!post || hydratedPostId !== postId)) return;
    const record = readRecovery(recoveryNamespaceRef.current);
    const shouldRestore =
      record !== null && (!post || Date.parse(record.updatedAt) > Date.parse(post.updated_at));
    const timer = window.setTimeout(() => {
      if (record && shouldRestore) {
        const removedAssetIds = new Set(record.removedAssetIds);
        removedAssetIdsRef.current = removedAssetIds;
        setAttachments((previous) =>
          restoredAttachmentRows(previous, record.attachments, removedAssetIds),
        );
        setSharedContent(record.sharedContent);
        setChannelOverrides(record.channelOverrides);
        setAttachmentOverrides(recoveredAttachmentOverrides(record));
        setSelectedProfileIds([...record.profileIds]);
        setSelectedChannelIds([...record.selectedChannelIds]);
        profileCopiesRef.current = recoveredProfileCopies(record);
        if (record.scheduleDate) setScheduleDate(record.scheduleDate);
        markDirty();
      }
      setReadNamespace(recoveryNamespace);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [
    functionalConsent,
    hydratedPostId,
    markDirty,
    post,
    postId,
    profileCopiesRef,
    readNamespace,
    recoveryNamespace,
    recoveryNamespaceRef,
    removedAssetIdsRef,
    setAttachmentOverrides,
    setAttachments,
    setChannelOverrides,
    setScheduleDate,
    setSelectedChannelIds,
    setSelectedProfileIds,
    setSharedContent,
  ]);

  return {
    functionalConsent,
    isRestorePending: functionalConsent && readNamespace !== recoveryNamespace,
  };
}
