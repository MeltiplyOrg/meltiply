import { Check, Image as ImageIcon } from "lucide-react";
import { Button } from "@meltiply/ui/button";
import { Switch } from "@meltiply/ui/switch";
import { platformAccountName } from "@/lib/platform-accounts";
import { useI18n } from "@/lib/i18n";
import { assetIdsOf } from "./attachment-state";
import type { ChannelDraft } from "./channel-drafts";
import { ComposerSection } from "./composer-section";
import type { Attachments } from "./use-attachments";

export function ChannelAttachments({
  draft,
  attachments,
}: {
  draft: ChannelDraft;
  attachments: Attachments;
}) {
  const { t } = useI18n();
  const { channel } = draft;
  const selectedIds = new Set(assetIdsOf(draft.attachments));
  const inherits = !attachments.attachmentOverrides[channel.id];
  const included = inherits || draft.attachments.length > 0;
  const rows = attachments.attachments;
  return (
    <ComposerSection
      icon={ImageIcon}
      title={t("Attachments for {name}", { name: platformAccountName(channel) })}
    >
      <label
        htmlFor={`channel-media-${channel.id}`}
        className="flex min-h-12 cursor-pointer items-center justify-between gap-3"
      >
        <span className="flex min-w-0 flex-col gap-1">
          <span id={`channel-media-label-${channel.id}`} className="text-xs font-medium text-ink">
            {t("Use post attachments")}
          </span>
          <span
            id={`channel-media-state-${channel.id}`}
            className="text-(length:--font-size-micro) text-ink-3"
          >
            {inherits
              ? t("All post attachments")
              : included
                ? t("Selected attachments")
                : t("Text only")}
          </span>
        </span>
        <Switch
          id={`channel-media-${channel.id}`}
          aria-labelledby={`channel-media-label-${channel.id}`}
          aria-describedby={`channel-media-state-${channel.id}`}
          checked={included}
          onCheckedChange={(checked) => attachments.setForChannel(channel.id, checked ? null : [])}
        />
      </label>
      {rows.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {rows.map((attachment, index) => {
            const assetId = attachment.assetId;
            if (!assetId) return null;
            const selected = selectedIds.has(assetId);
            return (
              <Button
                key={attachment.key}
                type="button"
                variant={selected ? "secondary" : "outline"}
                size="sm"
                aria-pressed={selected}
                className="text-xs h-8 gap-1.5 max-w-[12rem]"
                onClick={() => attachments.toggleForChannel(channel.id, assetId)}
              >
                {selected ? (
                  <Check className="size-3.5 shrink-0" />
                ) : (
                  <ImageIcon className="size-3.5 shrink-0" />
                )}
                <span className="truncate">
                  {index + 1}. {attachment.name}
                </span>
              </Button>
            );
          })}
        </div>
      )}
    </ComposerSection>
  );
}
