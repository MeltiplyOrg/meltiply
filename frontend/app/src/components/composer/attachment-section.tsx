import type React from "react";
import { useRef, useState } from "react";
import { Image as ImageIcon, Plus } from "lucide-react";
import { Button } from "@meltiply/ui/button";
import { Input } from "@meltiply/ui/input";
import { useSessionScope } from "@/hooks/use-session-scope";
import { useI18n } from "@/lib/i18n";
import { AttachmentTile } from "./attachment-tile";
import { ComposerSection } from "./composer-section";
import type { Attachments } from "./use-attachments";

interface AttachmentSectionProps {
  attachments: Attachments;
  hasOwner: boolean;
  pollAssets: boolean;
}

function AttachmentGrid({
  attachments,
  hasOwner,
  pollAssets,
  onPick,
}: AttachmentSectionProps & { onPick: (replaceKey: string | null) => void }) {
  const { t } = useI18n();
  const { isSignedIn } = useSessionScope();
  const rows = attachments.attachments;
  return (
    <div className="grid grid-cols-2 gap-3 @sm:grid-cols-3 @xl:grid-cols-4">
      {rows.map((attachment, index) => (
        <AttachmentTile
          key={attachment.key}
          attachment={attachment}
          index={index}
          count={rows.length}
          attachments={attachments}
          pollAsset={pollAssets}
          canReplace={hasOwner}
          onReplace={() => onPick(attachment.key)}
        />
      ))}
      <Button
        type="button"
        variant="outline"
        onClick={() => onPick(null)}
        disabled={!hasOwner || !isSignedIn}
        className="aspect-square h-auto w-full flex-col gap-1.5 rounded-control border-dashed font-normal text-ink-3 hover:text-ink"
      >
        <Plus className="size-4" />
        <span className="text-(length:--font-size-micro)">{t("Add Media")}</span>
      </Button>
    </div>
  );
}

export function AttachmentSection(props: AttachmentSectionProps) {
  const { attachments, hasOwner } = props;
  const { t } = useI18n();
  const { isSignedIn } = useSessionScope();
  const [isDragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const replaceTargetRef = useRef<string | null>(null);
  const count = attachments.attachments.length;
  const pick = (replaceKey: string | null) => {
    replaceTargetRef.current = replaceKey;
    fileInputRef.current?.click();
  };
  const handleFilesSelected = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    const replaceKey = replaceTargetRef.current;
    replaceTargetRef.current = null;
    attachments.addFiles(files, replaceKey);
  };
  return (
    <ComposerSection
      icon={ImageIcon}
      title={t("Attached Media ({count})", { count })}
      action={
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => pick(null)}
            disabled={!hasOwner || !isSignedIn}
            className="h-7 gap-1.5 px-2 text-(length:--font-size-control)"
          >
            <ImageIcon className="size-3.5" />
            {t("Add Media")}
          </Button>
          <Input
            ref={fileInputRef}
            type="file"
            multiple
            accept="image/*,video/*"
            className="hidden"
            aria-label={t("Add Media")}
            onChange={handleFilesSelected}
          />
        </div>
      }
    >
      <div
        onDragOver={(event: React.DragEvent<HTMLDivElement>) => {
          event.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(event: React.DragEvent<HTMLDivElement>) => {
          event.preventDefault();
          setDragActive(false);
          attachments.dropFiles(Array.from(event.dataTransfer.files));
        }}
        className={`rounded-control border border-dashed p-3 transition-colors ${
          isDragActive ? "border-foreground bg-inset" : "border-line"
        }`}
      >
        {count > 0 && <AttachmentGrid {...props} onPick={pick} />}
        {count === 0 && (
          <div className="flex flex-col items-center gap-2 py-5 text-center">
            <ImageIcon className="size-4 text-ink-3" aria-hidden="true" />
            <p className="text-(length:--font-size-micro) text-ink-3">
              {t("Drag images or videos here, or use Add Media. Attachments keep their order.")}
            </p>
          </div>
        )}
      </div>
    </ComposerSection>
  );
}
