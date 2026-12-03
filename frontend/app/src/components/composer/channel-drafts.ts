import { platformAccountName } from "@/lib/platform-accounts";
import { platformDisplayName } from "@/lib/platforms";
import { resolveSignature } from "@/lib/publishing-preferences";
import type {
  Distribution,
  PlatformAccount,
  PlatformCapability,
  Post,
  TikTokPublishingRequirements,
} from "@/types";
import {
  attachmentKeysOf,
  mediaKindsOf,
  selectedAttachments,
  type AttachmentEntry,
  type AttachmentOverrides,
} from "./attachment-state";
import type { ChannelOverride, ChannelOverrides } from "./composer-recovery";
import {
  providerDescriptorFor,
  settingsForAttachmentOrder,
  type PostTargetDraft,
} from "./platform-settings";
import type { ContentRules, ProviderSettings, Translate } from "./provider-descriptor";

export interface ChannelDraft {
  channel: PlatformAccount;
  label: string;
  override: ChannelOverride | undefined;
  settings: ProviderSettings;
  content: string;
  signature: string | null;
  defaultSignature: string | null;
  attachments: AttachmentEntry[];
  capability: PlatformCapability | undefined;
  captionLimit: number | null;
}

export interface ChannelDraftSources {
  channels: readonly PlatformAccount[];
  overrides: ChannelOverrides;
  sharedContent: string;
  signatureTemplate: string | undefined;
  profileNames: ReadonlyMap<string, string>;
  attachments: AttachmentEntry[];
  attachmentOverrides: AttachmentOverrides;
  capabilityByPlatform: ReadonlyMap<string, PlatformCapability>;
}

function channelLabels(channels: readonly PlatformAccount[]): Map<string, string> {
  const perProvider = new Map<string, number>();
  for (const channel of channels) {
    const provider = channel.platform.toLowerCase();
    perProvider.set(provider, (perProvider.get(provider) ?? 0) + 1);
  }
  const labels = new Map<string, string>();
  for (const channel of channels) {
    const provider = channel.platform.toLowerCase();
    const platformName = platformDisplayName(channel.platform);
    labels.set(
      channel.id,
      (perProvider.get(provider) ?? 0) > 1
        ? `${platformName} · ${platformAccountName(channel)}`
        : platformName,
    );
  }
  return labels;
}

function signatureSnapshot(
  override: ChannelOverride | undefined,
  defaultSignature: string | null,
): string | null {
  if (override && Object.hasOwn(override, "signature")) return override.signature ?? null;
  return defaultSignature;
}

export function channelDrafts(sources: ChannelDraftSources): ChannelDraft[] {
  const labels = channelLabels(sources.channels);
  return sources.channels.map((channel) => {
    const override = sources.overrides[channel.id];
    const capability = sources.capabilityByPlatform.get(channel.platform.toLowerCase());
    const defaultSignature =
      sources.signatureTemplate === undefined
        ? null
        : resolveSignature(sources.signatureTemplate, {
            brandProfileName: sources.profileNames.get(channel.brand_profile_id) ?? "",
            channelName: platformAccountName(channel),
            platform: channel.platform,
          });
    return {
      channel,
      label: labels.get(channel.id) ?? platformDisplayName(channel.platform),
      override,
      settings: override?.settings ?? {},
      content: override?.hasOverride ? override.content : sources.sharedContent,
      signature: signatureSnapshot(override, defaultSignature),
      defaultSignature,
      attachments: selectedAttachments(
        sources.attachments,
        sources.attachmentOverrides[channel.id],
      ),
      capability,
      captionLimit: capability?.max_caption_length ?? null,
    };
  });
}

export function sharedCaptionLimit(drafts: readonly ChannelDraft[]): number | null {
  let limit: number | null = null;
  for (const { captionLimit } of drafts) {
    if (captionLimit === null) continue;
    limit = limit === null ? captionLimit : Math.min(limit, captionLimit);
  }
  return limit;
}

export function contentRulesFor(draft: ChannelDraft): ContentRules {
  const provider = draft.channel.platform;
  return (
    providerDescriptorFor(provider)?.contentRules?.(draft.settings, {
      platform: provider.toLowerCase(),
      mediaKinds: mediaKindsOf(draft.attachments),
    }) ?? {}
  );
}

export type TikTokRequirements = Readonly<Record<string, TikTokPublishingRequirements | null>>;

export function postTargets(
  drafts: readonly ChannelDraft[],
  attachmentOverrides: AttachmentOverrides,
  requirements: TikTokRequirements,
  purpose: "draft" | "publication",
): PostTargetDraft[] {
  return drafts.map((draft) => {
    const { channel, override } = draft;
    const target: PostTargetDraft = { platform_account_id: channel.id };
    providerDescriptorFor(channel.platform)?.applyTarget?.(
      target,
      settingsForAttachmentOrder(draft.settings, attachmentKeysOf(draft.attachments)),
      mediaKindsOf(draft.attachments),
      requirements[channel.id] ?? null,
      purpose,
    );
    target.description_override = override?.hasOverride ? override.content : null;
    target.signature = draft.signature;
    const attachmentIds = attachmentOverrides[channel.id];
    if (attachmentIds) target.attachment_ids = [...attachmentIds];
    return target;
  });
}

export function providerErrors(
  drafts: readonly ChannelDraft[],
  requirements: TikTokRequirements,
  t: Translate,
): string[] {
  return drafts.flatMap(
    (draft) =>
      providerDescriptorFor(draft.channel.platform)?.validate?.({
        channelName: platformAccountName(draft.channel),
        settings: draft.settings,
        capability: draft.capability,
        requirements: requirements[draft.channel.id] ?? null,
        mediaKinds: mediaKindsOf(draft.attachments),
        t,
      }) ?? [],
  );
}

export function overridesFromPost(
  post: Post,
  platformByAccountId: Readonly<Record<string, string | undefined>>,
): ChannelOverrides {
  const overrides: ChannelOverrides = {};
  const distributionByAccount = new Map<string, Distribution>();
  for (const distribution of post.distributions) {
    const accountId = distribution.platform_account_id;
    if (accountId && !distributionByAccount.has(accountId)) {
      distributionByAccount.set(accountId, distribution);
    }
  }
  for (const target of post.targets) {
    const platform =
      platformByAccountId[target.platform_account_id] ??
      distributionByAccount.get(target.platform_account_id)?.platform ??
      "";
    const descriptor = providerDescriptorFor(platform);
    const content = target.description_override ?? post.default_text;
    overrides[target.platform_account_id] = {
      content,
      hasOverride:
        target.description_override !== null && target.description_override !== post.default_text,
      settings: settingsForAttachmentOrder(
        descriptor?.readTarget?.(target) ?? {},
        target.attachment_ids ?? post.attachments.map((attachment) => attachment.asset_id),
      ),
      signature: target.signature,
    };
  }
  return overrides;
}
