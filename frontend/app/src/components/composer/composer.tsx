import { DestinationSelector } from "@/components/workspace/destination-selector";
import { useSessionScope } from "@/hooks/use-session-scope";
import { useI18n } from "@/lib/i18n";
import type { WorkspaceView } from "@/lib/navigation";
import { ChannelSections } from "./channel-section";
import { ComposerActionBar } from "./composer-action-bar";
import { ComposerFeedback } from "./composer-feedback";
import { LeaveDialog } from "./leave-dialog";
import { PublishingSection } from "./publishing-section";
import { SharedContentSection } from "./shared-content-section";
import { useComposer } from "./use-composer";
import { useLeaveGuard, type LeaveGuard } from "./use-leave-guard";

export interface ComposerProps {
  initialPostId?: string;
  initialDate?: Date | string;
  onPostSuccess?: () => void;
  onNavigate?: (view: WorkspaceView, options?: { search?: string }) => void;
}

type ComposerModel = ReturnType<typeof useComposer>;

function DestinationColumn({ model, guard }: { model: ComposerModel; guard: LeaveGuard }) {
  const { identity, status, targets, schedule } = model.state;
  return (
    <div className="flex min-w-0 flex-col gap-6 @4xl:-my-1 @4xl:min-h-0 @4xl:w-85 @4xl:shrink-0 @4xl:overflow-y-auto @4xl:border-l @4xl:border-line @4xl:py-1 @4xl:pr-1 @4xl:pl-6">
      <DestinationSelector
        brandProfiles={targets.brandProfiles}
        accounts={targets.accounts}
        selectedChannelIds={targets.selectedChannelIds}
        onChannelToggle={targets.toggleChannelSelection}
        onNavigate={guard.requestNavigate}
        selectedProfileIds={targets.selectedProfileIds}
        onProfilesChange={(ids) => {
          targets.setSelectedProfileIds(ids);
          status.markDirty();
        }}
      />
      <PublishingSection
        schedule={schedule}
        channelCount={targets.selectedChannels.length}
        profileCount={targets.selectedProfileIds.length}
        membership={identity.postQuery.data?.queue_membership}
        markDirty={status.markDirty}
        onManageQueues={() => guard.requestNavigate("queues")}
      />
    </div>
  );
}

function composerAvailability({ state, recovery }: ComposerModel, isSignedIn: boolean) {
  const { postId, hydratedPostId, ownerProfileId, postQuery } = state.identity;
  const postLoadError = postQuery.error;
  const isPostLoading = postId !== null && !postQuery.data && !postLoadError;
  const profileMismatch =
    postQuery.data !== undefined &&
    ownerProfileId !== null &&
    postQuery.data.brand_profile_id !== ownerProfileId;
  const isInitializing =
    !postLoadError &&
    (isPostLoading || (postId !== null && hydratedPostId !== postId) || recovery.isRestorePending);
  const submitBlocked =
    state.outcome.isSubmitting ||
    isInitializing ||
    Boolean(postLoadError) ||
    !isSignedIn ||
    ownerProfileId === null ||
    profileMismatch;
  return { profileMismatch, isInitializing, submitBlocked };
}

export function Composer({ initialPostId, initialDate, onPostSuccess, onNavigate }: ComposerProps) {
  const { t } = useI18n();
  const { isSignedIn } = useSessionScope();
  const model = useComposer({ initialPostId, initialDate, onPostSuccess });
  const { state, channels, recovery, submit } = model;
  const { identity, status, outcome, schedule, targets } = state;
  const guard = useLeaveGuard({
    onNavigate,
    blocked: status.isDirty && !recovery.functionalConsent,
    saveDraft: () => submit("draft"),
  });
  const { profileMismatch, isInitializing, submitBlocked } = composerAvailability(
    model,
    isSignedIn,
  );
  const { publishMode, scheduleDate } = schedule;
  const busy = isInitializing || outcome.isSubmitting;

  return (
    <fieldset
      disabled={busy}
      aria-busy={busy}
      className="@container flex min-h-0 min-w-0 grow flex-col gap-5 @4xl:overflow-hidden"
    >
      <ComposerFeedback {...state} profileMismatch={profileMismatch} />

      <div className="flex min-w-0 grow flex-col gap-6 @4xl:min-h-0 @4xl:flex-1 @4xl:flex-row @4xl:items-stretch">
        <div
          aria-label={t("Post content")}
          tabIndex={0}
          className="hide-scrollbar flex min-w-0 flex-1 flex-col gap-6 @4xl:-my-1 @4xl:-ml-1 @4xl:min-h-0 @4xl:overflow-y-auto @4xl:overscroll-contain @4xl:py-1 @4xl:pr-2 @4xl:pl-1"
        >
          <SharedContentSection state={state} channels={channels} />
          <ChannelSections state={state} channels={channels} />
        </div>
        <DestinationColumn model={model} guard={guard} />
      </div>

      <ComposerActionBar
        savedAt={status.savedAt}
        isDirty={status.isDirty}
        publishMode={publishMode}
        postId={identity.postId}
        profileCount={targets.selectedProfileIds.length}
        disabled={
          submitBlocked ||
          (publishMode !== "draft" && channels.providerErrors.length > 0) ||
          (publishMode === "schedule" && !scheduleDate)
        }
        isSubmitting={outcome.isSubmitting}
        providerError={channels.providerErrors[0]}
        onSubmit={() => void submit(publishMode)}
      />

      <LeaveDialog guard={guard} />
    </fieldset>
  );
}
