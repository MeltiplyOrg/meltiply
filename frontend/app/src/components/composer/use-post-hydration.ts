import { useEffect } from "react";
import { useSessionScope } from "@/hooks/use-session-scope";
import { usePlatforms } from "@/lib/queries";
import type { Post } from "@/types";
import { withPostAttachments } from "./attachment-state";
import { overridesFromPost } from "./channel-drafts";
import { attachmentOverridesFromPost } from "./composer-content";
import type { ComposerState } from "./use-composer-state";

function postChannelIds(post: Post): string[] {
  const channelIds = new Set<string>(post.targets.map((target) => target.platform_account_id));
  for (const distribution of post.distributions) {
    if (distribution.platform_account_id) channelIds.add(distribution.platform_account_id);
  }
  return [...channelIds];
}

export function usePostHydration({
  identity,
  status,
  content,
  targets,
  schedule,
  attachments,
}: ComposerState): void {
  const scope = useSessionScope();
  const platformsPending = usePlatforms(scope, { brandProfileId: null }).isPending;
  const { postId, hydratedPostId, setHydratedPostId, ownerProfileId } = identity;
  const post = identity.postQuery.data;
  const { markClean, dirtyRef } = status;
  const { setSharedContent, setChannelOverrides } = content;
  const { platformByAccountId, setSelectedChannelIds } = targets;
  const { loadScheduledInstant, setPublishMode, setSelectedQueueId } = schedule;
  const { setAttachments, setAttachmentOverrides, removedAssetIdsRef } = attachments;

  useEffect(() => {
    if (
      !scope.isSignedIn ||
      ownerProfileId === null ||
      !post ||
      !postId ||
      hydratedPostId === postId
    )
      return;
    if (platformsPending) return;
    const channelIds = postChannelIds(post);
    const scheduledAt = post.distributions.find(
      (distribution) => distribution.status === "scheduled" && distribution.scheduled_at,
    )?.scheduled_at;
    const timer = window.setTimeout(() => {
      setHydratedPostId(postId);
      setSharedContent(post.default_text);
      setChannelOverrides(overridesFromPost(post, platformByAccountId));
      setAttachmentOverrides(attachmentOverridesFromPost(post));
      setSelectedChannelIds(channelIds);
      if (scheduledAt) {
        loadScheduledInstant(scheduledAt);
        setPublishMode("schedule");
      }
      if (post.queue_membership) {
        setSelectedQueueId(post.queue_membership.queue_id);
        setPublishMode("queue");
      }
      markClean(post.updated_at);
      removedAssetIdsRef.current = new Set();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [
    hydratedPostId,
    loadScheduledInstant,
    markClean,
    ownerProfileId,
    platformByAccountId,
    platformsPending,
    post,
    postId,
    removedAssetIdsRef,
    scope.isSignedIn,
    setAttachmentOverrides,
    setChannelOverrides,
    setHydratedPostId,
    setPublishMode,
    setSelectedChannelIds,
    setSelectedQueueId,
    setSharedContent,
  ]);

  useEffect(() => {
    if (!post) return;
    setAttachments((previous) =>
      withPostAttachments(previous, post, removedAssetIdsRef.current, dirtyRef.current),
    );
  }, [dirtyRef, post, removedAssetIdsRef, setAttachments]);
}
