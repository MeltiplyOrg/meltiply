import type { Dispatch, RefObject, SetStateAction } from "react";
import { userFacingErrorMessage } from "@/lib/frontend-errors";
import type { Language } from "@/lib/i18n";
import { createAssetUpload, type AssetUploadStatus, type AssetUploadTask } from "@/lib/upload";
import type { Asset } from "@/types";
import {
  terminalUploadStatuses,
  withReplacementAsset,
  type AttachmentEntry,
  type AttachmentOverrides,
  type ReplacedSelections,
} from "./attachment-state";

export interface UploadContext {
  brandProfileId: string;
  workspaceId: string | null;
  language: Language;
  composerIdentityRef: RefObject<string>;
  postIdRef: RefObject<string | null>;
  tasksRef: RefObject<Map<string, AssetUploadTask>>;
  filesRef: RefObject<Map<string, File>>;
  objectUrlsRef: RefObject<Set<string>>;
  setAttachments: Dispatch<SetStateAction<AttachmentEntry[]>>;
  setAttachmentOverrides: Dispatch<SetStateAction<AttachmentOverrides>>;
  setPendingOwnershipAssetIds: Dispatch<SetStateAction<string[] | null>>;
  markDirty: () => void;
}

function previewUrlFor(file: File, objectUrls: Set<string>): string {
  try {
    const url = URL.createObjectURL(file);
    objectUrls.add(url);
    return url;
  } catch {
    return "";
  }
}

function startingEntry(file: File, key: string, previewUrl: string): AttachmentEntry {
  return {
    assetId: null,
    assetStatus: "pending_upload",
    assetType: file.type.startsWith("video/") ? "video" : "image",
    failureMessage: null,
    key,
    mimeType: file.type,
    name: file.name,
    hasLocalFile: true,
    percent: 0,
    previewUrl,
    task: null,
    uploadStatus: "creating",
  };
}

function completedEntry(item: AttachmentEntry, asset: Asset): AttachmentEntry {
  return {
    ...item,
    assetId: asset.id,
    assetStatus: asset.status,
    assetType: asset.asset_type,
    failureMessage: asset.failure?.message ?? null,
    mimeType: asset.mime_type ?? item.mimeType,
    percent: 100,
    task: null,
    uploadStatus: asset.status === "processing" ? "processing" : "complete",
  };
}

export function beginUpload(
  context: UploadContext,
  file: File,
  key: string,
  index: number | null,
  replaced: ReplacedSelections | null,
): void {
  const { composerIdentityRef, tasksRef, setAttachments } = context;
  const identityAtStart = composerIdentityRef.current;
  const isStale = () => composerIdentityRef.current !== identityAtStart;
  const entry = startingEntry(file, key, previewUrlFor(file, context.objectUrlsRef.current));
  setAttachments((previous) => {
    if (index === null) return [...previous, entry];
    return [...previous.slice(0, index), entry, ...previous.slice(index)];
  });
  context.filesRef.current.set(key, file);
  context.markDirty();

  const update = (change: (item: AttachmentEntry) => AttachmentEntry) =>
    setAttachments((previous) => previous.map((item) => (item.key === key ? change(item) : item)));
  const patch = (changes: Partial<AttachmentEntry>) => {
    if (!isStale()) update((item) => ({ ...item, ...changes }));
  };
  const adoptReplacedAsset = (assetId: string) => {
    if (!replaced || replaced.length === 0) return;
    context.setAttachmentOverrides((previous) => withReplacementAsset(previous, replaced, assetId));
  };

  const task = createAssetUpload({
    brandProfileId: context.brandProfileId,
    file,
    onProgress: (percent) => patch({ percent }),
    onSessionStart: (assetId) => {
      patch({ assetId });
      if (isStale()) return;
      adoptReplacedAsset(assetId);
      if (context.postIdRef.current) {
        context.setPendingOwnershipAssetIds((previous) => [
          ...(previous ?? []).filter((id) => id !== assetId),
          assetId,
        ]);
      }
    },
    onStatusChange: (uploadStatus: AssetUploadStatus) => {
      patch({ uploadStatus });
      if (terminalUploadStatuses.has(uploadStatus)) tasksRef.current.delete(key);
    },
    workspaceId: context.workspaceId,
  });
  tasksRef.current.set(key, task);
  patch({ task });

  const settle = async () => {
    try {
      const asset = await task.result;
      tasksRef.current.delete(key);
      if (isStale()) return;
      adoptReplacedAsset(asset.id);
      update((item) => completedEntry(item, asset));
    } catch (error) {
      tasksRef.current.delete(key);
      if (isStale()) return;
      const cancelled = error instanceof Error && error.name === "UploadCancelledError";
      update((item) => ({
        ...item,
        failureMessage: userFacingErrorMessage(error, context.language),
        task: null,
        uploadStatus: cancelled ? "cancelled" : "failed",
      }));
    }
  };
  void settle();
}
