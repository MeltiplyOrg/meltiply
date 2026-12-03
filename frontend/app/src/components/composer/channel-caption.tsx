import type React from "react";
import { Button } from "@meltiply/ui/button";
import { Switch } from "@meltiply/ui/switch";
import { Textarea } from "@meltiply/ui/textarea";
import { platformAccountName } from "@/lib/platform-accounts";
import { useI18n } from "@/lib/i18n";
import { captionWithSignature } from "@/lib/publishing-preferences";
import { CaptionCount } from "./caption-count";
import type { ChannelDraft } from "./channel-drafts";
import { clampCaption } from "./composer-content";
import type { ChannelOverride } from "./composer-recovery";

export function ChannelCaption({
  draft,
  sharedContent,
  hasSignatureTemplate,
  onChange,
}: {
  draft: ChannelDraft;
  sharedContent: string;
  hasSignatureTemplate: boolean;
  onChange: (updates: Partial<ChannelOverride>) => void;
}) {
  const { t } = useI18n();
  const { channel, content, signature, captionLimit } = draft;
  const id = `channel-override-text-${channel.id}`;
  return (
    <>
      <div className="flex flex-col gap-2">
        <label htmlFor={id} className="text-xs font-medium text-ink-3">
          {t("Custom Text for {name}", { name: platformAccountName(channel) })}
        </label>
        <Textarea
          id={id}
          value={content}
          onChange={(event: React.ChangeEvent<HTMLTextAreaElement>) =>
            onChange({
              hasOverride: true,
              content: clampCaption(event.target.value, captionLimit),
            })
          }
          autoGrow
          className="min-h-36 max-h-72 resize-none font-normal"
        />
        <CaptionCount
          className="text-(length:--font-size-micro) text-ink-3 self-end font-mono"
          caption={captionWithSignature(content, signature)}
          limit={captionLimit}
        />
        {(signature || hasSignatureTemplate) && (
          <label className="flex min-h-12 items-center justify-between gap-3 text-xs text-ink-3">
            {t("Include signature for this Channel")}
            <Switch
              checked={Boolean(signature)}
              onCheckedChange={(enabled) =>
                onChange({ signature: enabled ? draft.defaultSignature : null })
              }
            />
          </label>
        )}
        {signature && (
          <div className="rounded-control border border-line bg-field px-3 py-2">
            <p className="text-(length:--font-size-micro) font-medium text-ink-3">
              {t("Signature preview")}
            </p>
            <p className="mt-1 whitespace-pre-wrap text-xs text-ink-2">{signature}</p>
          </div>
        )}
      </div>
      {draft.override?.hasOverride && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="self-start text-xs"
          onClick={() => onChange({ hasOverride: false, content: sharedContent })}
        >
          {t("Remove Custom Override")}
        </Button>
      )}
    </>
  );
}
