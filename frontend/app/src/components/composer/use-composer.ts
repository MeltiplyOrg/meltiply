import { useAttachmentOwnership } from "./use-attachment-ownership";
import { useChannelDrafts } from "./use-channel-drafts";
import { useComposerRecovery } from "./use-composer-recovery";
import { useComposerReset, useComposerState } from "./use-composer-state";
import { useComposerSubmit } from "./use-composer-submit";
import { usePostHydration } from "./use-post-hydration";

export function useComposer({
  initialPostId,
  initialDate,
  onPostSuccess,
}: {
  initialPostId: string | undefined;
  initialDate: Date | string | undefined;
  onPostSuccess: (() => void) | undefined;
}) {
  const state = useComposerState(initialPostId, initialDate);
  const resetComposer = useComposerReset(state);
  const recovery = useComposerRecovery(state);
  usePostHydration(state);
  useAttachmentOwnership({
    attachments: state.attachments,
    owner: state.attachmentOwner,
    postId: state.identity.postId,
    selectedProfileIds: state.targets.selectedProfileIds,
    setErrorMessage: state.outcome.setErrorMessage,
  });
  const channels = useChannelDrafts(state);
  const submit = useComposerSubmit(state, channels, resetComposer, onPostSuccess);
  return { state, channels, recovery, submit };
}
