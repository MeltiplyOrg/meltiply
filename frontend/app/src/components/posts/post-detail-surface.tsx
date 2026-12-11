import { lazy, Suspense, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  CalendarDays,
  CalendarClock,
  Edit3,
  Trash2,
  RotateCw,
  ExternalLink,
  Clock,
  TriangleAlert,
  Images,
  CircleDot,
  Share2,
  Ban,
} from "lucide-react";
import { Button } from "@meltiply/ui/button";
import { RollingCount } from "@meltiply/ui/rolling-count";
import { Tooltip, TooltipContent, TooltipTrigger } from "@meltiply/ui/tooltip";
import { Input } from "@meltiply/ui/input";
import { PlatformIcon } from "@/components/primitives/platform-icon";
import { StatusBadge } from "./status-badge";
import { BroadcastControls } from "./broadcast-controls";
import { toast } from "@meltiply/ui/toast";
import { useLatchedValue } from "@meltiply/ui/use-latched-value";
import { useSessionScope } from "@/hooks/use-session-scope";
import { useRetryDistribution, useUpdateScheduledDistribution } from "@/lib/queries";
import { userFacingErrorMessage } from "@/lib/frontend-errors";
import { useI18n } from "@/lib/i18n";
import { usePublishingTimeZone } from "@/context/publishing-timezone.context";
import { useWorkspace } from "@/context/workspace.context";
import { instantToWallClock, wallClockToInstant } from "@/lib/publishing-preferences";
import { MeasuredSkeleton } from "@meltiply/ui/measured-skeleton";
import { platformDisplayName } from "@/lib/platforms";
import { platformAccountName } from "@/lib/platform-accounts";
import { isCancellablePublicationStatus } from "@/lib/publication-status";
import {
  formatPostDate,
  resolveCancellableDistributionIds,
  resolvePostAnalytics,
  resolveRowCaption,
  normalizePostStatus,
} from "./posts-helpers";
import type { PostDestructiveRequest, PostDetailItem, PostRow } from "./types";
import type { PostDrawerSurface } from "./posts-drawer";
import { PostAnalyticsSectionSample } from "./post-analytics-sample";

const PostAnalyticsSection = lazy(() =>
  import("./post-analytics-section").then((module) => ({ default: module.PostAnalyticsSection })),
);

function toLocalInputValue(value: string | null | undefined, timeZone: string): string {
  return value
    ? instantToWallClock(value, timeZone, false)
    : instantToWallClock(new Date(Date.now() + 60 * 60 * 1000), timeZone);
}

function ChannelOutcomeRow({
  item,
  postAttachments,
  canMutate,
  queueOwned,
  onRequestDelete,
}: {
  item: PostDetailItem;
  postAttachments: number;
  canMutate: boolean;
  queueOwned: boolean;
  onRequestDelete: (distributionIds: string[]) => void;
}) {
  const { t, language } = useI18n();
  const timeZone = usePublishingTimeZone();
  const scope = useSessionScope();
  const { canWriteContent } = useWorkspace();
  const retry = useRetryDistribution(scope);
  const reschedule = useUpdateScheduledDistribution(scope);
  const [rescheduleOpen, setRescheduleOpen] = useState(false);
  const [rescheduleValue, setRescheduleValue] = useState("");

  const distribution = item.distribution;
  const status = item.status;
  const channelName = item.integration
    ? platformAccountName(item.integration)
    : distribution
      ? platformDisplayName(distribution.platform)
      : null;
  const provider = item.integration?.platform ?? distribution?.platform ?? "";
  const scheduledLabel = formatPostDate(distribution?.scheduled_at, timeZone, language);
  const publishedLabel = formatPostDate(distribution?.published_at, timeZone, language);
  const cancellable = distribution ? isCancellablePublicationStatus(status) : false;
  const retryable = status === "failed" && distribution?.failure?.retryable === true;
  const failureText =
    distribution?.failure?.code === "tiktok_unaudited_client_can_only_post_to_private_accounts"
      ? t(
          "TikTok has not audited this app yet. Direct Post works only if the TikTok account is private and Privacy Level is “Private (Self Only)”. Change both and create a new post, or use Send to TikTok inbox.",
        )
      : item.errorMessage;
  const attachmentSelection = item.target?.attachment_ids ?? null;
  const narrowsMedia =
    !distribution?.publication &&
    attachmentSelection !== null &&
    attachmentSelection.length !== postAttachments;
  const hasCaptionOverride =
    !distribution?.publication &&
    Boolean(item.target?.title_override ?? item.target?.description_override ?? null);

  const applyReschedule = () => {
    if (!distribution || !rescheduleValue) return;
    const next = wallClockToInstant(rescheduleValue, timeZone);
    if (!next) return;
    reschedule
      .mutateAsync({ id: distribution.id, input: { scheduled_at: next } })
      .then(() => {
        setRescheduleOpen(false);
        toast(t("Post rescheduled"), {
          description: t("{channel} scheduled for {date}", {
            channel: channelName ?? platformDisplayName(provider),
            date: formatPostDate(next, timeZone, language) ?? next,
          }),
          variant: "success",
        });
      })
      .catch((cause: unknown) => {
        toast(t("Could not reschedule this post"), {
          description: userFacingErrorMessage(cause, language),
          variant: "error",
        });
      });
  };

  const applyRetry = () => {
    if (!distribution) return;
    retry
      .mutateAsync(distribution.id)
      .then(() =>
        toast(t("Retry queued"), {
          description: channelName ?? platformDisplayName(provider),
          variant: "success",
        }),
      )
      .catch((cause: unknown) =>
        toast(t("Could not retry this post"), {
          description: userFacingErrorMessage(cause, language),
          variant: "error",
        }),
      );
  };

  return (
    <article
      aria-label={channelName ?? t("Unassigned channel")}
      className="flex flex-col gap-2 border-b border-line py-3 last:border-b-0"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-surface shadow-hairline">
            <PlatformIcon provider={provider} className="size-4" />
          </span>
          <div className="min-w-0">
            <p className="text-(length:--font-size-control) font-medium text-ink truncate">
              {channelName ?? t("Unassigned channel")}
            </p>
            <p className="text-(length:--font-size-micro) text-ink-3 truncate">
              {provider ? platformDisplayName(provider) : t("No platform")}
            </p>
          </div>
        </div>
        <StatusBadge status={status} />
      </div>

      {!distribution && (
        <p className="text-(length:--font-size-micro) text-ink-2">
          {t(
            "Saved destination — not scheduled yet. Scheduling or removing this Channel leaves every other Channel's result unchanged.",
          )}
        </p>
      )}

      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 text-(length:--font-size-micro)">
        {scheduledLabel && (
          <div className="flex items-center gap-1.5 text-ink-2">
            <Clock className="size-3 text-ink-3" />
            <dt className="text-ink-3">{t("Scheduled")}:</dt>
            <dd className="font-medium">{scheduledLabel}</dd>
          </div>
        )}
        {publishedLabel && (
          <div className="flex items-center gap-1.5 text-ink-2">
            <Clock className="size-3 text-ink-3" />
            <dt className="text-ink-3">{t("Published")}:</dt>
            <dd className="font-medium">{publishedLabel}</dd>
          </div>
        )}
        {item.attachments.length > 0 && (
          <div className="flex items-center gap-1.5 text-ink-2">
            <Images className="size-3 text-ink-3" />
            <dt className="text-ink-3">{t("Attachments")}:</dt>
            <dd className="font-medium">
              {narrowsMedia
                ? t("{count} of {total} ordered", {
                    count: item.attachments.length,
                    total: postAttachments,
                  })
                : t("{count} ordered", { count: item.attachments.length })}
            </dd>
          </div>
        )}
      </dl>

      {hasCaptionOverride && (
        <p className="text-(length:--font-size-micro) text-ink-2">
          {t("This Channel publishes its own caption for the post.")}
        </p>
      )}

      {status === "needs_reconciliation" && (
        <p className="flex items-start gap-1.5 text-(length:--font-size-micro) text-orange">
          <TriangleAlert className="size-3.5 shrink-0 mt-px" />
          {t(
            "This post's state could not be confirmed with the platform. It may need manual review.",
          )}
        </p>
      )}

      {failureText && (
        <p className="rounded-control border border-red/20 bg-red-tint px-2 py-1.5 text-(length:--font-size-micro) text-red">
          {failureText}
        </p>
      )}

      {distribution?.status === "delivered" && (
        <p className="text-xs text-ink-3">
          {t(
            "Delivered to the provider; not a published Post. Finish the native draft, inbox handoff, experiment, or broadcast on its provider.",
          )}
        </p>
      )}
      {canWriteContent && distribution?.provider_reference?.startsWith("live:") && (
        <BroadcastControls key={distribution.id} distributionId={distribution.id} />
      )}
      {distribution?.status === "delivered" && distribution.provider_reference && (
        <label className="flex min-w-0 flex-col gap-1 text-xs text-ink-3">
          {t("Provider reference (not a published Post ID)")}
          <Input readOnly value={distribution.provider_reference} />
        </label>
      )}

      {distribution?.provider_warnings?.includes("instagram_crossshare_failed") && (
        <p role="status" className="text-xs text-red">
          {t(
            "The Threads Post published, but sharing it to Instagram Stories failed. Do not retry the Threads publication.",
          )}
        </p>
      )}
      {distribution?.provider_warnings?.includes("instagram_publish_partial") && (
        <p role="status" className="text-xs text-red">
          {t(
            "Instagram published this Post, but some requested content was not attached. Check it on Instagram; do not publish it again.",
          )}
        </p>
      )}

      {distribution?.platform_url && (
        <a
          href={distribution.platform_url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-(length:--font-size-micro) font-medium text-accent-ink hover:underline w-fit"
        >
          <ExternalLink className="size-3" />
          {t("View on {platform}", { platform: platformDisplayName(provider) })}
        </a>
      )}

      {canMutate && distribution && (retryable || cancellable) && (
        <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1 border-t border-line/60">
          {retryable && (
            <Button
              variant="outline"
              size="sm"
              disabled={retry.isPending}
              onClick={applyRetry}
              className="gap-1"
            >
              <RotateCw className="size-3" />
              {retry.isPending ? t("Retrying…") : t("Retry")}
            </Button>
          )}
          {cancellable && (
            <>
              <Button
                variant="outline"
                size="sm"
                disabled={queueOwned}
                title={
                  queueOwned ? t("Remove this Post from its Queue before rescheduling.") : undefined
                }
                onClick={() => {
                  setRescheduleValue(toLocalInputValue(distribution.scheduled_at, timeZone));
                  setRescheduleOpen((open) => !open);
                }}
                className="gap-1"
              >
                <CalendarDays className="size-3" />
                {t("Reschedule")}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => onRequestDelete([distribution.id])}
                className="gap-1 text-destructive border-destructive/30 hover:bg-destructive/10"
              >
                <Trash2 className="size-3" />
                {t("Cancel")}
              </Button>
            </>
          )}
        </div>
      )}

      {canMutate && rescheduleOpen && cancellable && (
        <div className="flex items-center gap-2 rounded-control border border-line bg-surface p-2">
          <Input
            type="datetime-local"
            value={rescheduleValue}
            onChange={(event) => setRescheduleValue(event.target.value)}
            className="flex-1 bg-page"
          />
          <Button
            variant="default"
            size="sm"
            disabled={reschedule.isPending || !rescheduleValue}
            onClick={applyReschedule}
          >
            {reschedule.isPending ? t("Saving…") : t("Apply")}
          </Button>
        </div>
      )}
    </article>
  );
}

export interface PostDetailSurfaceProps {
  post: PostRow | null;
  canMutate: boolean;
  canDelete: boolean;
  onClose: () => void;
  onEdit?: (postId: string) => void;
  onRequestDelete?: (request: PostDestructiveRequest) => void;
  extraActions?: React.ReactNode;
}

export function usePostDetailSurface({
  post: livePost,
  canMutate,
  canDelete,
  onClose,
  onEdit,
  onRequestDelete,
  extraActions,
}: PostDetailSurfaceProps): PostDrawerSurface | null {
  const { t, language } = useI18n();
  const timeZone = usePublishingTimeZone();
  const post = useLatchedValue(livePost);

  const surface = useMemo(() => {
    if (!post) return null;

    const caption = resolveRowCaption(post);
    const dateLabel = formatPostDate(post.date, timeZone, language);
    const assignedLabel = formatPostDate(
      post.post?.queue_membership?.assigned_at,
      timeZone,
      language,
    );
    const attachments = post.post?.attachments ?? [];
    const isDraft = post.post?.status === "draft";
    const cancellableIds = resolveCancellableDistributionIds(post);
    const editable = Boolean(isDraft || cancellableIds.length > 0);
    const analytics = resolvePostAnalytics(post);

    const status = normalizePostStatus(post);

    return {
      open: livePost !== null,
      contentKey: `post:${post.id}`,
      title: t("Post details"),
      breadcrumb: (
        <span className="flex min-w-0 items-center gap-2">
          <span>{t("Posts")}</span>
          <span className="text-ink-3">/</span>
          <code className="truncate text-(length:--font-size-micro) text-ink-3" title={post.id}>
            {post.id}
          </code>
        </span>
      ),
      description: dateLabel
        ? t("{count} channel(s) · {date}", { count: post.channels.length, date: dateLabel })
        : t("{count} channel(s)", { count: post.channels.length }),
      actions: (
        <>
          {canMutate && editable && onEdit && (
            <Button
              variant="ghost"
              size="sm"
              className="gap-1.5 text-(length:--font-size-control)"
              onClick={() => onEdit(post.id)}
            >
              <Edit3 className="size-3.5" />
              {t("Edit post")}
            </Button>
          )}
          {canMutate && cancellableIds.length > 0 && onRequestDelete && (
            <Button
              variant="ghost"
              size="sm"
              className="gap-1.5 text-(length:--font-size-control)"
              onClick={() =>
                onRequestDelete({
                  kind: "cancel-channels",
                  postId: post.id,
                  brandProfileId: post.brandProfileId,
                  distributionIds: cancellableIds,
                })
              }
            >
              <Ban className="size-3.5" />
              {t("Cancel all pending")}
            </Button>
          )}
          {canDelete && onRequestDelete && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="text-ink-3 hover:text-red"
                  aria-label={isDraft ? t("Delete draft") : t("Delete post")}
                  onClick={() =>
                    onRequestDelete({
                      kind: "delete-post",
                      postId: post.id,
                      brandProfileId: post.brandProfileId,
                      distributionIds: [],
                    })
                  }
                >
                  <Trash2 className="size-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{isDraft ? t("Delete draft") : t("Delete post")}</TooltipContent>
            </Tooltip>
          )}
          {extraActions}
        </>
      ),
      onClose,
      body: (
        <>
          <h2 className="text-(length:--text-title) font-semibold leading-snug tracking-tight text-ink">
            {post.post?.title || t("Post details")}
          </h2>
          <dl className="mt-3 grid grid-cols-[112px_minmax(0,1fr)] items-center gap-y-0.5 text-(length:--font-size-control)">
            <dt className="flex min-h-control items-center gap-1.75 text-ink-2">
              <CircleDot className="size-3.5 shrink-0 text-ink-3" />
              {t("Status")}
            </dt>
            <dd className="flex min-h-control items-center">
              <StatusBadge status={status} compact />
            </dd>
            <dt className="flex min-h-control items-center gap-1.75 text-ink-2">
              <Share2 className="size-3.5 shrink-0 text-ink-3" />
              {t("Channels")}
            </dt>
            <dd className="flex min-h-control items-center text-ink">
              <RollingCount value={post.channels.length} />
            </dd>
            {dateLabel && (
              <>
                <dt className="flex min-h-control items-center gap-1.75 text-ink-2">
                  <CalendarDays className="size-3.5 shrink-0 text-ink-3" />
                  {isDraft ? t("Created") : t("Publish date")}
                </dt>
                <dd className="flex min-h-control items-center text-ink">{dateLabel}</dd>
              </>
            )}
            {post.post?.queue_membership && (
              <>
                <dt className="flex min-h-control items-center gap-1.75 text-ink-2">
                  <CalendarClock className="size-3.5 shrink-0 text-ink-3" />
                  {t("Queue")}
                </dt>
                <dd className="flex min-h-control min-w-0 items-center text-ink">
                  <Link className="min-w-0 break-words text-accent-ink underline" to="/queues">
                    {post.post.queue_membership.queue_name}
                  </Link>
                </dd>
                <dt className="flex min-h-control items-center gap-1.75 text-ink-2">
                  <Clock className="size-3.5 shrink-0 text-ink-3" />
                  {t("Assigned time")}
                </dt>
                <dd className="flex min-h-control items-center text-ink">
                  <time className="tabular-nums" dateTime={post.post.queue_membership.assigned_at}>
                    {assignedLabel ?? post.post.queue_membership.assigned_at}
                  </time>
                </dd>
              </>
            )}
          </dl>
          <section className="mt-6.5">
            <h3 className="mb-2 text-(length:--font-size-ui) font-semibold">{t("Caption")}</h3>
            <p className="whitespace-pre-wrap break-words text-(length:--font-size-ui) leading-relaxed text-ink-2">
              {caption || t("No caption")}
            </p>
          </section>

          {attachments.length > 0 && (
            <section className="mt-6.5">
              <h3 className="mb-2 flex items-center gap-2 text-(length:--font-size-ui) font-semibold">
                {t("Attachments")}
                <span className="text-xs font-normal text-ink-3">
                  <RollingCount value={attachments.length} />
                </span>
              </h3>
              <div className="flex items-center gap-2 overflow-x-auto">
                {attachments.map((attachment) => {
                  const path =
                    attachment.asset.thumbnail_url ?? attachment.asset.download_url ?? null;
                  return (
                    <div
                      key={attachment.asset_id}
                      className="size-12 shrink-0 overflow-hidden rounded-control border border-line bg-page flex items-center justify-center"
                    >
                      {path ? (
                        <img src={path} alt="" className="size-full object-cover" />
                      ) : (
                        <Images className="size-4 text-ink-3" />
                      )}
                    </div>
                  );
                })}
                <span className="text-[11px] text-ink-3 shrink-0">
                  {t("{count} ordered attachment(s)", { count: attachments.length })}
                </span>
              </div>
            </section>
          )}

          {analytics.visible && (
            <Suspense
              fallback={
                <MeasuredSkeleton
                  label={t("Loading…")}
                  sample={
                    <PostAnalyticsSectionSample
                      awaiting={analytics.awaiting}
                      metricIds={analytics.metrics.map((metric) => metric.id)}
                      untrackedIds={analytics.untracked}
                    />
                  }
                />
              }
            >
              <PostAnalyticsSection analytics={analytics} />
            </Suspense>
          )}

          <section className="mt-6.5">
            <h3 className="mb-2 flex items-center gap-2 text-(length:--font-size-ui) font-semibold">
              {t("Channels")}
              <span className="text-xs font-normal text-ink-3">
                <RollingCount value={post.channels.length} />
              </span>
            </h3>
            {post.channels.map((item) => (
              <ChannelOutcomeRow
                key={item.id}
                item={item}
                postAttachments={attachments.length}
                canMutate={canMutate}
                queueOwned={Boolean(post.post?.queue_membership)}
                onRequestDelete={(ids) =>
                  onRequestDelete?.({
                    kind: "cancel-channels",
                    postId: post.id,
                    brandProfileId: post.brandProfileId,
                    distributionIds: ids,
                  })
                }
              />
            ))}
          </section>
        </>
      ),
    };
  }, [
    post,
    livePost,
    canMutate,
    canDelete,
    onClose,
    onEdit,
    onRequestDelete,
    extraActions,
    language,
    t,
    timeZone,
  ]);

  return surface;
}
