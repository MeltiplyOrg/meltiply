import { useCallback, useEffect, useRef } from "react";
import { useSessionScope } from "@/hooks/use-session-scope";
import { defaultSignatureTemplate } from "@/lib/publishing-preferences";
import { usePublishingPreferences } from "@/lib/queries";
import { useAttachments } from "./use-attachments";
import { useComposerContent } from "./use-composer-content";
import { useComposerIdentity } from "./use-composer-identity";
import { useComposerOutcome } from "./use-composer-outcome";
import { useComposerSchedule } from "./use-composer-schedule";
import { useComposerTargets } from "./use-composer-targets";
import { useDraftStatus } from "./use-draft-status";

export function useComposerState(
  initialPostId: string | undefined,
  initialDate: Date | string | undefined,
) {
  const identity = useComposerIdentity(initialPostId);
  const { ownerProfileId, composerIdentity, composerIdentityRef, postIdRef } = identity;
  const preferences = usePublishingPreferences(useSessionScope()).data;
  const status = useDraftStatus();
  const content = useComposerContent();
  const targets = useComposerTargets(composerIdentity, ownerProfileId);
  const outcome = useComposerOutcome(composerIdentity);
  const attachmentOwner = {
    ownerProfileId,
    composerIdentityRef,
    postIdRef,
    markDirty: status.markDirty,
  };
  const attachments = useAttachments(attachmentOwner);
  const schedule = useComposerSchedule({
    initialDate,
    initialPostId,
    timeZone: preferences?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    selectedProfileIds: targets.selectedProfileIds,
  });
  return {
    identity,
    status,
    content,
    targets,
    outcome,
    attachments,
    attachmentOwner,
    schedule,
    signatureTemplate: defaultSignatureTemplate(preferences?.signature_templates ?? [])?.body,
  };
}
export type ComposerState = ReturnType<typeof useComposerState>;

export function useComposerReset({
  identity,
  status,
  content,
  targets,
  outcome,
  attachments,
  schedule,
}: ComposerState): () => void {
  const { composerIdentity, setCreatedPostId, setHydratedPostId } = identity;
  const { markClean } = status;
  const { setSelectedChannelIds } = targets;
  const resetContent = content.reset;
  const resetOutcome = outcome.reset;
  const resetAttachments = attachments.reset;
  const resetSchedule = schedule.reset;
  const { cancelUploads } = attachments;

  const resetComposer = useCallback(() => {
    resetOutcome();
    resetContent();
    resetAttachments();
    resetSchedule();
    setSelectedChannelIds(null);
    setHydratedPostId(null);
    markClean(null);
  }, [
    markClean,
    resetAttachments,
    resetContent,
    resetOutcome,
    resetSchedule,
    setHydratedPostId,
    setSelectedChannelIds,
  ]);

  const seenIdentityRef = useRef<string | null>(null);
  useEffect(() => {
    if (seenIdentityRef.current === null) {
      seenIdentityRef.current = composerIdentity;
      return;
    }
    if (seenIdentityRef.current === composerIdentity) return;
    seenIdentityRef.current = composerIdentity;
    cancelUploads();
    setCreatedPostId(null);
    resetComposer();
  }, [cancelUploads, composerIdentity, resetComposer, setCreatedPostId]);

  return resetComposer;
}
