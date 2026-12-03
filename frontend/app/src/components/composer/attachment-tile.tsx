import { useEffect, useRef, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronUp,
  Image as ImageIcon,
  Loader2,
  Pause,
  Play,
  Replace,
  Upload,
  X,
} from "lucide-react";
import { Button } from "@meltiply/ui/button";
import { cn } from "@meltiply/ui/utils";
import { MediaPreview } from "@/components/media/media-preview";
import { useSessionScope } from "@/hooks/use-session-scope";
import { useI18n } from "@/lib/i18n";
import { useAsset } from "@/lib/queries";
import type { Asset } from "@/types";
import {
  activeUploadStatuses,
  attachmentPhase,
  terminalUploadStatuses,
  type AttachmentEntry,
} from "./attachment-state";
import type { Attachments } from "./use-attachments";

function AttachmentStatusPoller({
  assetId,
  assetStatus,
  onAssetUpdate,
}: {
  assetId: string;
  assetStatus: Asset["status"] | null;
  onAssetUpdate: (asset: Asset) => void;
}) {
  const scope = useSessionScope();
  const assetQuery = useAsset(
    scope,
    assetId,
    assetStatus !== "ready" && assetStatus !== "failed" && assetStatus !== "deleted",
  );
  const asset = assetQuery.data;
  const lastSeenRef = useRef<string>("");
  useEffect(() => {
    if (!asset) return;
    const signature = `${asset.id}:${asset.status}:${asset.failure?.message ?? ""}:${asset.mime_type ?? ""}`;
    if (signature === lastSeenRef.current) return;
    lastSeenRef.current = signature;
    onAssetUpdate(asset);
  }, [asset, onAssetUpdate]);
  return null;
}

function TileAction({
  label,
  disabled,
  danger,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  danger?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="default"
      size="icon"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "size-5 rounded-full bg-surface/80 text-ink shadow",
        danger ? "hover:bg-red hover:text-ink-inverse" : "hover:bg-accent-tint",
      )}
    >
      {children}
    </Button>
  );
}

interface TileProps {
  attachment: AttachmentEntry;
  index: number;
  count: number;
  attachments: Attachments;
  canReplace: boolean;
  onReplace: () => void;
}

function TileActions({ attachment, index, count, attachments, canReplace, onReplace }: TileProps) {
  const { t } = useI18n();
  const { key, name, uploadStatus, task } = attachment;
  const isActive = uploadStatus !== null && activeUploadStatuses.has(uploadStatus);
  const position = { index: index + 1 };
  const cancellable = uploadStatus !== null && !terminalUploadStatuses.has(uploadStatus);
  return (
    <div className="absolute top-1 right-1 flex max-w-full flex-wrap justify-end gap-0.5 opacity-100 transition-opacity [@media(hover:hover)_and_(pointer:fine)]:opacity-0 group-hover:opacity-100 focus-within:opacity-100">
      <TileAction
        label={t("Move attachment {index} earlier", position)}
        disabled={index === 0}
        onClick={() => attachments.move(index, -1)}
      >
        <ChevronUp className="size-3" />
      </TileAction>
      <TileAction
        label={t("Move attachment {index} later", position)}
        disabled={index === count - 1}
        onClick={() => attachments.move(index, 1)}
      >
        <ChevronDown className="size-3" />
      </TileAction>
      <TileAction
        label={t("Replace attachment {index}", position)}
        disabled={!canReplace}
        onClick={onReplace}
      >
        <Replace className="size-3" />
      </TileAction>
      {uploadStatus === "failed" && attachment.hasLocalFile && (
        <TileAction
          label={t("Retry upload of {name}", { name })}
          onClick={() => attachments.retry(key)}
        >
          <Upload className="size-3" />
        </TileAction>
      )}
      {isActive &&
        (uploadStatus === "paused" ? (
          <TileAction label={t("Resume upload of {name}", { name })} onClick={() => task?.resume()}>
            <Play className="size-3" />
          </TileAction>
        ) : (
          <TileAction label={t("Pause upload of {name}", { name })} onClick={() => task?.pause()}>
            <Pause className="size-3" />
          </TileAction>
        ))}
      <TileAction
        label={
          cancellable
            ? t("Cancel upload of {name}", { name })
            : t("Remove attachment {index}", position)
        }
        danger
        onClick={() => attachments.remove(key)}
      >
        <X className="size-3" />
      </TileAction>
    </div>
  );
}

export function AttachmentTile({ pollAsset, ...props }: TileProps & { pollAsset: boolean }) {
  const { t } = useI18n();
  const { attachment, index, attachments } = props;
  const phase = attachmentPhase(attachment, t);
  const isActive =
    attachment.uploadStatus !== null && activeUploadStatuses.has(attachment.uploadStatus);
  return (
    <div className="relative group aspect-square rounded-control border border-line overflow-hidden bg-hover">
      {attachment.assetId !== null && pollAsset && (
        <AttachmentStatusPoller
          assetId={attachment.assetId}
          assetStatus={attachment.assetStatus}
          onAssetUpdate={attachments.applyAssetUpdate}
        />
      )}
      <MediaPreview
        assetId={attachment.assetId ?? ""}
        assetType={attachment.assetType ?? undefined}
        hintPath={attachment.mimeType ?? attachment.name}
        fallbackSrc={attachment.previewUrl}
        enabled={attachment.assetId !== null && attachment.assetStatus === "ready"}
        alt={attachment.name || t("media")}
        className="size-full object-cover"
        empty={
          <div className="size-full flex items-center justify-center text-ink-3">
            {!phase.ready && !phase.failed ? (
              <Loader2 className="size-5 animate-spin" />
            ) : (
              <ImageIcon className="size-5" />
            )}
          </div>
        }
      />
      <div
        className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-1 bg-surface/85 px-1 py-0.5 text-(length:--font-size-micro) text-ink"
        role="status"
      >
        <span className="truncate">
          {index + 1}. {attachment.name}
        </span>
        <span className={phase.failed ? "text-red" : phase.ready ? "text-green" : "text-ink-3"}>
          {phase.label}
        </span>
      </div>
      {isActive && attachment.percent < 100 && (
        <div
          className="absolute inset-x-0 top-0 h-1 bg-surface/60"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={attachment.percent}
          aria-label={t("Upload progress for {name}", { name: attachment.name })}
        >
          <div
            data-attachment-progress
            className="h-1 bg-accent w-[var(--attachment-progress)]"
            style={{
              "--attachment-progress": `${attachment.percent}%`,
            }}
          />
        </div>
      )}
      {phase.message && (
        <p className="absolute inset-x-0 top-1 px-1 text-(length:--font-size-micro) leading-tight text-red">
          {phase.message}
        </p>
      )}
      <TileActions {...props} />
    </div>
  );
}
