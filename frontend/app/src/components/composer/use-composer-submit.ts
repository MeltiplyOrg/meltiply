import { useWorkspace } from "@/context/workspace.context";
import { useSessionScope } from "@/hooks/use-session-scope";
import { ApiError } from "@/lib/api";
import { userFacingErrorMessage } from "@/lib/frontend-errors";
import { useI18n } from "@/lib/i18n";
import { wallClockToInstant } from "@/lib/publishing-preferences";
import { useCreatePost, useSchedulePost, useUpdatePost } from "@/lib/queries";
import type { PublishMode } from "./composer-content";
import { clearRecovery } from "./composer-recovery";
import {
  submitProfileCopies,
  submitSinglePost,
  type SubmitEffects,
  type SubmitRequest,
} from "./composer-submit";
import { validateSubmission } from "./composer-validation";
import type { ChannelDraftModel } from "./use-channel-drafts";
import type { ComposerState } from "./use-composer-state";

function submissionErrors(
  state: ComposerState,
  channels: ChannelDraftModel,
  type: PublishMode,
  t: SubmitEffects["t"],
): string[] {
  const { identity, content, targets, outcome, schedule } = state;
  const { selectedProfileIds } = targets;
  return validateSubmission({
    type,
    drafts: channels.drafts,
    attachments: state.attachments.attachments,
    selectedProfileIds,
    ownerProfileId: identity.ownerProfileId,
    profileNames: identity.profileNames,
    sharedContent: content.sharedContent,
    scheduleIsValid: wallClockToInstant(schedule.scheduleDate, schedule.timeZone) !== null,
    queueIsValid:
      schedule.selectedQueue !== undefined &&
      selectedProfileIds.length === 1 &&
      selectedProfileIds[0] === identity.ownerProfileId &&
      outcome.profileCopiesRef.current.size === 0,
    capabilitiesPending: targets.capabilitiesPending,
    providerErrors: channels.providerErrors,
    t,
  });
}

function submitRequest(
  state: ComposerState,
  channels: ChannelDraftModel,
  type: PublishMode,
  brandProfileId: string,
  workspaceId: string | null,
): SubmitRequest {
  const { identity, content, targets, schedule, attachments } = state;
  return {
    type,
    brandProfileId,
    selectedProfileIds: targets.selectedProfileIds,
    profileIdByChannelId: new Map(
      targets.selectedChannels.map((channel) => [channel.id, channel.brand_profile_id]),
    ),
    attachments: attachments.attachments,
    files: attachments.filesRef.current,
    sharedContent: content.sharedContent,
    postId: identity.postId,
    workspaceId,
    queueId: schedule.selectedQueueId,
    scheduledAt: () => wallClockToInstant(schedule.scheduleDate, schedule.timeZone),
    buildTargets: channels.buildTargets,
  };
}

function useSubmitEffects(
  state: ComposerState,
  resetComposer: () => void,
  onPostSuccess: (() => void) | undefined,
): () => SubmitEffects {
  const scope = useSessionScope();
  const { t } = useI18n();
  const { refreshWorkspace } = useWorkspace();
  const createPost = useCreatePost(scope);
  const updatePost = useUpdatePost(scope);
  const schedulePost = useSchedulePost(scope);
  const { identity, status, outcome, attachments } = state;

  return () => {
    const namespace = identity.recoveryNamespaceRef.current;
    const composerIdentity = identity.composerIdentityRef.current;
    return {
      t,
      copiesRef: outcome.profileCopiesRef,
      batchAbortRef: outcome.batchAbortRef,
      create: createPost.mutateAsync,
      update: updatePost.mutateAsync,
      schedule: schedulePost.mutateAsync,
      setProgress: outcome.setProfileProgress,
      setErrorMessage: outcome.setErrorMessage,
      isStale: () => identity.composerIdentityRef.current !== composerIdentity,
      markDirty: status.markDirty,
      clearRecovery: () => clearRecovery(namespace),
      markClean: status.markClean,
      adoptSavedPost: (saved) => {
        identity.setCreatedPostId(saved.id);
        attachments.removedAssetIdsRef.current = new Set();
        status.markClean(saved.updated_at);
        identity.setHydratedPostId(saved.id);
      },
      releaseComposition: () => {
        identity.setCreatedPostId(null);
        resetComposer();
      },
      refreshWorkspace,
      onPostSuccess,
    };
  };
}

export function useComposerSubmit(
  state: ComposerState,
  channels: ChannelDraftModel,
  resetComposer: () => void,
  onPostSuccess: (() => void) | undefined,
) {
  const scope = useSessionScope();
  const { t, language } = useI18n();
  const submitEffects = useSubmitEffects(state, resetComposer, onPostSuccess);
  const { identity, targets, outcome, attachments } = state;

  return async (type: PublishMode): Promise<boolean> => {
    outcome.setErrorMessage(null);
    const errors = submissionErrors(state, channels, type, t);
    outcome.setValidationErrors(errors);
    const brandProfileId = identity.ownerProfileId;
    if (errors.length > 0 || brandProfileId === null) return false;
    const effects = submitEffects();
    const request = submitRequest(state, channels, type, brandProfileId, scope.workspaceId);
    const needsCopies =
      targets.selectedProfileIds.length !== 1 || targets.selectedProfileIds[0] !== brandProfileId;

    outcome.setIsSubmitting(true);
    try {
      await attachments.ownershipSyncRef.current;
      outcome.setErrorMessage(null);
      if (type !== "queue" && (needsCopies || outcome.profileCopiesRef.current.size > 0)) {
        return await submitProfileCopies(request, effects, type);
      }
      return await submitSinglePost(request, effects);
    } catch (error) {
      if (effects.isStale()) return false;
      const details =
        error instanceof ApiError
          ? error.details.flatMap((detail) => (detail.message ? [detail.message] : []))
          : [];
      if (details.length > 0) outcome.setValidationErrors(details);
      else outcome.setErrorMessage(userFacingErrorMessage(error, language));
      return false;
    } finally {
      outcome.setIsSubmitting(false);
    }
  };
}
