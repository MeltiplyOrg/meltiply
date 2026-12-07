import type { AssetUploadStatus, AssetUploadTask } from "@/lib/upload";
import type { Asset, Post } from "@/types";
import type { TranslationValues } from "@/lib/i18n";

export interface AttachmentEntry {
  key: string;
  assetId: string | null;
  name: string;
  mimeType: string | null;
  assetType: Asset["asset_type"] | null;
  uploadStatus: AssetUploadStatus | null;
  percent: number;
  assetStatus: Asset["status"] | null;
  failureMessage: string | null;
  previewUrl: string;
  task: AssetUploadTask | null;
  hasLocalFile: boolean;
}

export type AttachmentOverrides = Record<string, string[]>;
export type ReplacedSelections = ReadonlyArray<readonly [string, number]>;

export const terminalUploadStatuses: ReadonlySet<AssetUploadStatus> = new Set([
  "cancelled",
  "complete",
  "completing",
  "failed",
  "processing",
]);

export const activeUploadStatuses: ReadonlySet<AssetUploadStatus> = new Set([
  "creating",
  "uploading",
  "paused",
  "offline",
]);

type Translate = (message: string, values?: TranslationValues) => string;

interface AttachmentPhaseCopy {
  failed: boolean;
  label: string;
  message: string | null;
  ready: boolean;
}

function failedPhase(message: string, t: Translate): AttachmentPhaseCopy {
  return { failed: true, label: t("Failed"), message, ready: false };
}

function pendingPhase(label: string): AttachmentPhaseCopy {
  return { failed: false, label, message: null, ready: false };
}

export function attachmentPhase(attachment: AttachmentEntry, t: Translate): AttachmentPhaseCopy {
  const { assetStatus, failureMessage, uploadStatus } = attachment;
  if (uploadStatus === "failed")
    return failedPhase(failureMessage ?? t("Upload failed. Retry or remove this attachment."), t);
  if (uploadStatus === "paused") return pendingPhase(t("Paused"));
  if (uploadStatus === "offline") return pendingPhase(t("Offline"));
  if (uploadStatus === "creating") return pendingPhase(t("Preparing"));
  if (uploadStatus === "uploading") return pendingPhase(t("Uploading"));
  if (uploadStatus === "cancelled") return pendingPhase(t("Cancelled"));
  if (assetStatus === "failed")
    return failedPhase(failureMessage ?? t("This attachment could not be processed."), t);
  if (
    assetStatus === "pending_upload" ||
    assetStatus === "uploading" ||
    assetStatus === "processing"
  )
    return pendingPhase(t("Processing"));
  return { failed: false, label: t("Ready"), message: null, ready: true };
}

export function assetIdsOf(attachments: readonly AttachmentEntry[]): string[] {
  return attachments.flatMap((attachment) => (attachment.assetId ? [attachment.assetId] : []));
}

export function mediaKindsOf(attachments: readonly AttachmentEntry[]): Asset["asset_type"][] {
  return attachments.flatMap((attachment) => (attachment.assetType ? [attachment.assetType] : []));
}

export function attachmentKeysOf(attachments: readonly AttachmentEntry[]): string[] {
  return attachments.map((attachment) => attachment.assetId ?? attachment.key);
}

export function selectedAttachments(
  attachments: AttachmentEntry[],
  override: readonly string[] | undefined,
): AttachmentEntry[] {
  if (!override) return attachments;
  const byAssetId = new Map<string, AttachmentEntry>();
  for (const attachment of attachments) {
    if (attachment.assetId) byAssetId.set(attachment.assetId, attachment);
  }
  const ordered: AttachmentEntry[] = [];
  for (const assetId of override) {
    const attachment = byAssetId.get(assetId);
    if (attachment) ordered.push(attachment);
  }
  return ordered;
}

export function restoredAttachmentRows(
  previous: AttachmentEntry[],
  saved: ReadonlyArray<
    Readonly<Pick<AttachmentEntry, "assetType" | "mimeType" | "name"> & { assetId: string }>
  >,
  removedAssetIds: ReadonlySet<string>,
): AttachmentEntry[] {
  const remaining = new Map<string, AttachmentEntry>();
  for (const entry of previous) if (entry.assetId) remaining.set(entry.assetId, entry);
  const rows: AttachmentEntry[] = [];
  for (const attachment of saved) {
    if (removedAssetIds.has(attachment.assetId)) continue;
    const existing = remaining.get(attachment.assetId);
    rows.push(
      existing ?? {
        assetId: attachment.assetId,
        assetStatus: null,
        assetType: attachment.assetType,
        failureMessage: null,
        hasLocalFile: false,
        key: `restored-${attachment.assetId}`,
        mimeType: attachment.mimeType,
        name: attachment.name,
        percent: 100,
        previewUrl: "",
        task: null,
        uploadStatus: null,
      },
    );
    remaining.delete(attachment.assetId);
  }
  for (const entry of previous) {
    if (!entry.assetId || (remaining.has(entry.assetId) && !removedAssetIds.has(entry.assetId))) {
      rows.push(entry);
    }
  }
  return rows;
}

type AssetSnapshot = Pick<Asset, "status" | "asset_type" | "failure" | "mime_type" | "title">;

function mergeAssetSnapshot(entry: AttachmentEntry, asset: AssetSnapshot): AttachmentEntry {
  const merged: AttachmentEntry = {
    ...entry,
    assetStatus: asset.status,
    assetType: asset.asset_type,
    failureMessage: asset.failure?.message ?? entry.failureMessage,
    mimeType: asset.mime_type ?? entry.mimeType,
    name: asset.title || entry.name,
    percent: asset.status === "failed" ? entry.percent : 100,
  };
  return merged.assetStatus === entry.assetStatus &&
    merged.failureMessage === entry.failureMessage &&
    merged.name === entry.name &&
    merged.assetType === entry.assetType
    ? entry
    : merged;
}

export function withAssetUpdate(previous: AttachmentEntry[], asset: Asset): AttachmentEntry[] {
  let changed = false;
  const next = previous.map((entry) => {
    if (entry.assetId !== asset.id) return entry;
    const merged = mergeAssetSnapshot(entry, asset);
    if (merged !== entry) changed = true;
    return merged;
  });
  return changed ? next : previous;
}

function postAttachmentRow(remote: Post["attachments"][number]): AttachmentEntry {
  return {
    assetId: remote.asset_id,
    assetStatus: remote.asset.status,
    assetType: remote.asset.asset_type,
    failureMessage: remote.asset.failure?.message ?? null,
    hasLocalFile: false,
    key: `post-${remote.asset_id}`,
    mimeType: remote.asset.mime_type,
    name: remote.asset.title,
    percent: remote.asset.status === "failed" ? 0 : 100,
    previewUrl: "",
    task: null,
    uploadStatus: null,
  };
}

export function withPostAttachments(
  previous: AttachmentEntry[],
  post: Post,
  removedAssetIds: ReadonlySet<string>,
  isDirty: boolean,
): AttachmentEntry[] {
  const remoteByAssetId = new Map(post.attachments.map((item) => [item.asset_id, item]));
  let changed = false;
  const seenIds = new Set<string>();
  const next = previous.map((entry) => {
    if (!entry.assetId) return entry;
    seenIds.add(entry.assetId);
    const remote = remoteByAssetId.get(entry.assetId);
    if (!remote) return entry;
    const merged = mergeAssetSnapshot(entry, remote.asset);
    if (merged !== entry) changed = true;
    return merged;
  });
  for (const remote of post.attachments) {
    if (removedAssetIds.has(remote.asset_id) || seenIds.has(remote.asset_id) || isDirty) continue;
    next.push(postAttachmentRow(remote));
    changed = true;
  }
  return changed ? next : previous;
}

export function movedAttachment(
  previous: AttachmentEntry[],
  index: number,
  delta: number,
): AttachmentEntry[] {
  const target = index + delta;
  if (target < 0 || target >= previous.length) return previous;
  const next = [...previous];
  const [moved] = next.splice(index, 1);
  next.splice(target, 0, moved);
  return next;
}

export function selectionPositions(
  overrides: AttachmentOverrides,
  assetId: string,
): ReplacedSelections {
  const positions: Array<[string, number]> = [];
  for (const [channelId, assetIds] of Object.entries(overrides)) {
    const position = assetIds.indexOf(assetId);
    if (position >= 0) positions.push([channelId, position]);
  }
  return positions;
}

export function withoutSelectedAsset(
  previous: AttachmentOverrides,
  assetId: string,
): AttachmentOverrides {
  let changed = false;
  const next: AttachmentOverrides = {};
  for (const [channelId, assetIds] of Object.entries(previous)) {
    const kept = assetIds.filter((id) => id !== assetId);
    if (kept.length !== assetIds.length) changed = true;
    next[channelId] = kept;
  }
  return changed ? next : previous;
}

export function withReplacementAsset(
  previous: AttachmentOverrides,
  replaced: ReplacedSelections,
  assetId: string,
): AttachmentOverrides {
  let changed = false;
  const next = { ...previous };
  for (const [channelId, position] of replaced) {
    const current = next[channelId];
    if (!current || current.includes(assetId)) continue;
    const ordered = [...current];
    ordered.splice(Math.min(position, ordered.length), 0, assetId);
    next[channelId] = ordered;
    changed = true;
  }
  return changed ? next : previous;
}

export function toggledSelection(
  previous: AttachmentOverrides,
  attachments: readonly AttachmentEntry[],
  channelId: string,
  assetId: string,
) {
  const ordered = assetIdsOf(attachments);
  const current = previous[channelId] ?? ordered;
  const next = current.includes(assetId)
    ? current.filter((id) => id !== assetId)
    : ordered.filter((id) => current.includes(id) || id === assetId);
  return { ...previous, [channelId]: next };
}
