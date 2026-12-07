import { Loader2 } from "lucide-react";
import { Button } from "@meltiply/ui/button";
import { useI18n } from "@/lib/i18n";
import { publishModeAction, type PublishMode } from "./composer-content";
import { PUBLISH_MODE_ICONS } from "./publishing-section";
import type { Translate } from "./provider-descriptor";

function submitLabel(
  mode: PublishMode,
  postId: string | null,
  profileCount: number,
  t: Translate,
): string {
  if (profileCount <= 1) return publishModeAction(mode, postId, t);
  if (mode === "draft") return t("Save Drafts");
  return mode === "schedule" ? t("Schedule Posts") : t("Publish Posts");
}

export function ComposerActionBar({
  savedAt,
  isDirty,
  publishMode,
  postId,
  profileCount,
  disabled,
  isSubmitting,
  providerError,
  onSubmit,
}: {
  savedAt: string | null;
  isDirty: boolean;
  publishMode: PublishMode;
  postId: string | null;
  profileCount: number;
  disabled: boolean;
  isSubmitting: boolean;
  providerError: string | undefined;
  onSubmit: () => void;
}) {
  const { t, language } = useI18n();
  const PublishModeIcon = PUBLISH_MODE_ICONS[publishMode];
  return (
    <div className="sticky bottom-0 -mx-4 flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-line bg-surface px-4 pb-(--safe-control-bottom) pt-2.5 sm:-mx-6 sm:px-6">
      <p
        className="min-w-0 basis-full text-(length:--font-size-micro) text-ink-3 @sm:basis-0 @sm:flex-1"
        role="status"
      >
        {savedAt && !isDirty
          ? t("Saved to your workspace at {time}", {
              time: new Date(savedAt).toLocaleTimeString(language),
            })
          : isDirty
            ? t("Unsaved changes are kept in this browser until you save.")
            : t("Draft changes are saved to your workspace when you save.")}
      </p>
      <Button
        type="button"
        variant="default"
        size="sm"
        onClick={onSubmit}
        disabled={disabled}
        className="h-8 w-full shrink-0 gap-1.5 @sm:w-auto"
        title={
          publishMode === "draft"
            ? t("Saves this post's text, attachments, and channel settings without publishing")
            : providerError
        }
      >
        {isSubmitting ? (
          <Loader2 className="size-3.5 animate-spin" />
        ) : (
          <PublishModeIcon className="size-3.5" />
        )}
        {submitLabel(publishMode, postId, profileCount, t)}
      </Button>
    </div>
  );
}
