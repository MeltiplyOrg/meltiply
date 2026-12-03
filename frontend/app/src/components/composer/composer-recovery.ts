import { Schema } from "effect";
import { readFunctionalStorage, writeFunctionalStorage } from "@meltiply/ui/cookie-consent";
import type { AttachmentEntry, AttachmentOverrides } from "./attachment-state";
import type { ProfileCopy } from "./profile-copies";
import { providerSettingsSchema } from "./provider-descriptor";

const channelOverrideSchema = Schema.Struct({
  content: Schema.String,
  hasOverride: Schema.Boolean,
  settings: providerSettingsSchema,
  signature: Schema.optional(Schema.NullOr(Schema.String)),
});
export type ChannelOverride = typeof channelOverrideSchema.Type;
export type ChannelOverrides = Record<string, ChannelOverride>;

const composerRecoverySchema = Schema.Struct({
  attachmentOverrides: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  attachments: Schema.Array(
    Schema.Struct({
      assetId: Schema.String,
      assetType: Schema.NullOr(Schema.Literals(["image", "video"])),
      mimeType: Schema.NullOr(Schema.String),
      name: Schema.String,
    }),
  ),
  channelOverrides: Schema.Record(Schema.String, channelOverrideSchema),
  removedAssetIds: Schema.Array(Schema.String),
  scheduleDate: Schema.String,
  sharedContent: Schema.String,
  updatedAt: Schema.String,
  profileIds: Schema.Array(Schema.String),
  selectedChannelIds: Schema.Array(Schema.String),
  profileCopies: Schema.Record(
    Schema.String,
    Schema.Struct({
      postId: Schema.optional(Schema.String),
      updatedAt: Schema.optional(Schema.String),
      scheduledIntent: Schema.optional(Schema.String),
      assets: Schema.Record(Schema.String, Schema.String),
    }),
  ),
  version: Schema.Literal(2),
});
export type ComposerRecoveryRecord = typeof composerRecoverySchema.Type;

const recoveryKeyPrefix = "meltiply.composer.v2.";

export function readRecovery(namespace: string): ComposerRecoveryRecord | null {
  try {
    const raw = readFunctionalStorage(recoveryKeyPrefix + namespace);
    if (!raw) return null;
    return Schema.decodeUnknownSync(composerRecoverySchema)(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function writeRecovery(namespace: string, record: ComposerRecoveryRecord | null): void {
  try {
    writeFunctionalStorage(recoveryKeyPrefix + namespace, record ? JSON.stringify(record) : null);
  } catch {
    return;
  }
}

export function clearRecovery(namespace: string): void {
  writeFunctionalStorage(recoveryKeyPrefix + namespace, null);
}

export interface RecoverableComposition {
  attachmentOverrides: AttachmentOverrides;
  attachments: readonly AttachmentEntry[];
  channelOverrides: ChannelOverrides;
  removedAssetIds: ReadonlySet<string>;
  scheduleDate: string;
  sharedContent: string;
  profileIds: string[];
  selectedChannelIds: string[];
  profileCopies: ReadonlyMap<string, ProfileCopy>;
}

export function recoveryRecord(
  composition: RecoverableComposition,
  postId: string | null,
): ComposerRecoveryRecord | null {
  const attachments = composition.attachments.flatMap(({ assetId, assetType, mimeType, name }) =>
    assetId ? [{ assetId, assetType, mimeType, name }] : [],
  );
  if (!composition.sharedContent && attachments.length === 0 && !postId) return null;
  return {
    attachmentOverrides: composition.attachmentOverrides,
    attachments,
    channelOverrides: composition.channelOverrides,
    removedAssetIds: [...composition.removedAssetIds],
    scheduleDate: composition.scheduleDate,
    sharedContent: composition.sharedContent,
    profileIds: composition.profileIds,
    selectedChannelIds: composition.selectedChannelIds,
    profileCopies: Object.fromEntries(
      [...composition.profileCopies].map(([id, copy]) => [
        id,
        { ...copy, assets: Object.fromEntries(copy.assets) },
      ]),
    ),
    updatedAt: new Date().toISOString(),
    version: 2,
  };
}

export function recoveredAttachmentOverrides(record: ComposerRecoveryRecord): AttachmentOverrides {
  return Object.fromEntries(
    Object.entries(record.attachmentOverrides).map(([id, assets]) => [id, [...assets]]),
  );
}

export function recoveredProfileCopies(record: ComposerRecoveryRecord): Map<string, ProfileCopy> {
  return new Map(
    Object.entries(record.profileCopies).map(([id, copy]) => [
      id,
      { ...copy, assets: new Map(Object.entries(copy.assets)) },
    ]),
  );
}
