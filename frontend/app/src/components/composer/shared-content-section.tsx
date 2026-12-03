import type React from "react";
import { Layers } from "lucide-react";
import { RollingCount } from "@meltiply/ui/rolling-count";
import { Textarea } from "@meltiply/ui/textarea";
import { Trans, useI18n } from "@/lib/i18n";
import { AttachmentSection } from "./attachment-section";
import { CaptionCount } from "./caption-count";
import { clampCaption } from "./composer-content";
import { ComposerSection } from "./composer-section";
import type { ChannelDraftModel } from "./use-channel-drafts";
import type { ComposerState } from "./use-composer-state";

export function SharedContentSection({
  state,
  channels,
}: {
  state: ComposerState;
  channels: ChannelDraftModel;
}) {
  const { t } = useI18n();
  const { sharedContent, setSharedContent } = state.content;
  const { ownerProfileId, postId } = state.identity;
  const limit = channels.sharedCaptionLimit;
  return (
    <ComposerSection icon={Layers} title={t("Shared Content")}>
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <Textarea
            placeholder={t("What do you want to publish?")}
            aria-label={t("Shared Content")}
            value={sharedContent}
            onChange={(event: React.ChangeEvent<HTMLTextAreaElement>) => {
              setSharedContent(clampCaption(event.target.value, limit));
              state.status.markDirty();
            }}
            autoGrow
            className="min-h-36 max-h-72 resize-none font-normal"
          />
          <div className="flex flex-wrap items-center justify-between gap-2 text-(length:--font-size-micro) text-ink-3">
            <span>
              {ownerProfileId !== null && (
                <Trans
                  message="Targeting {count} channel(s)"
                  values={{
                    count: <RollingCount value={state.targets.selectedChannels.length} />,
                  }}
                />
              )}
            </span>
            <CaptionCount className="font-mono" caption={sharedContent} limit={limit} />
          </div>
        </div>

        <AttachmentSection
          attachments={state.attachments}
          hasOwner={ownerProfileId !== null}
          pollAssets={postId === null}
        />
      </div>
    </ComposerSection>
  );
}
