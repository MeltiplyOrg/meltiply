import { useMemo } from "react";
import { useI18n } from "@/lib/i18n";
import { attachmentKeysOf, selectedAttachments } from "./attachment-state";
import { channelDrafts, postTargets, providerErrors, sharedCaptionLimit } from "./channel-drafts";
import type { ChannelOverride } from "./composer-recovery";
import { settingsForAttachmentOrder } from "./platform-settings";
import type { ComposerState } from "./use-composer-state";

export function useChannelDrafts({
  identity,
  status,
  content,
  targets,
  attachments,
  signatureTemplate,
}: ComposerState) {
  const { t } = useI18n();
  const { profileNames } = identity;
  const { sharedContent, channelOverrides, tiktokRequirements, setChannelOverrides } = content;
  const { selectedChannels, capabilityByPlatform } = targets;
  const { attachments: rows, attachmentOverrides } = attachments;
  const drafts = useMemo(
    () =>
      channelDrafts({
        channels: selectedChannels,
        overrides: channelOverrides,
        sharedContent,
        signatureTemplate,
        profileNames,
        attachments: rows,
        attachmentOverrides,
        capabilityByPlatform,
      }),
    [
      attachmentOverrides,
      capabilityByPlatform,
      channelOverrides,
      profileNames,
      rows,
      selectedChannels,
      sharedContent,
      signatureTemplate,
    ],
  );
  const errors = useMemo(
    () => providerErrors(drafts, tiktokRequirements, t),
    [drafts, tiktokRequirements, t],
  );

  const changeOverride = (channelId: string, updates: Partial<ChannelOverride>) => {
    setChannelOverrides((previous) => ({
      ...previous,
      [channelId]: {
        ...previous[channelId],
        content: previous[channelId]?.content ?? sharedContent,
        hasOverride: previous[channelId]?.hasOverride ?? false,
        settings: previous[channelId]?.settings ?? {},
        ...updates,
        ...(updates.settings
          ? {
              settings: settingsForAttachmentOrder(
                updates.settings,
                attachmentKeysOf(selectedAttachments(rows, attachmentOverrides[channelId])),
              ),
            }
          : {}),
      },
    }));
    status.markDirty();
  };

  return {
    drafts,
    providerErrors: errors,
    sharedCaptionLimit: sharedCaptionLimit(drafts),
    changeOverride,
    buildTargets: (purpose: "draft" | "publication" = "draft") =>
      postTargets(drafts, attachmentOverrides, tiktokRequirements, purpose),
  };
}
export type ChannelDraftModel = ReturnType<typeof useChannelDrafts>;
