import type { ChannelIntegration } from "@/api/types";
import type { PlatformCapability } from "@/types";
import type { TranslationValues } from "@/lib/i18n";
import type { AttachmentEntry } from "./attachment-state";
import type { ChannelDraft } from "./channel-drafts";

export function translate(message: string, values: TranslationValues = {}): string {
  return message.replaceAll(/\{(\w+)\}/g, (_, key: string) => String(values[key]));
}

export function attachmentEntry(assetId: string | null, changes: Partial<AttachmentEntry> = {}) {
  return {
    key: `key-${assetId}`,
    assetId,
    name: `${assetId}.png`,
    mimeType: "image/png",
    assetType: "image",
    uploadStatus: null,
    percent: 100,
    assetStatus: "ready",
    failureMessage: null,
    previewUrl: "",
    task: null,
    hasLocalFile: false,
    ...changes,
  } satisfies AttachmentEntry;
}

export function channel(id: string, providerIdentifier: string, name = id): ChannelIntegration {
  return {
    id,
    name,
    providerIdentifier,
    brandProfileId: "profile-a",
    username: null,
    platformUserId: `${id}-user`,
    picture: null,
    disabled: false,
    refreshNeeded: false,
    type: "social",
  };
}

export function capability(
  platform: PlatformCapability["platform"],
  changes: Partial<PlatformCapability> = {},
): PlatformCapability {
  return {
    accepted_mime_types: [],
    analytics: false,
    asset_types: [],
    comments: false,
    connect_available: true,
    max_caption_length: null,
    max_file_size: null,
    max_hashtags: null,
    max_media_count: null,
    max_video_duration_sec: null,
    min_media_count: 0,
    multi_asset_types: [],
    notes: [],
    platform,
    publish: true,
    reply: false,
    ...changes,
  };
}

export function draft(providerIdentifier: string, changes: Partial<ChannelDraft> = {}) {
  return {
    channel: channel(providerIdentifier, providerIdentifier),
    label: providerIdentifier,
    override: undefined,
    settings: {},
    content: "Caption",
    signature: null,
    defaultSignature: null,
    attachments: [],
    capability: undefined,
    captionLimit: null,
    ...changes,
  } satisfies ChannelDraft;
}
