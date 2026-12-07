import { codePointLength } from "@meltiply/domain";
import { cn } from "@meltiply/ui/utils";
import { useI18n } from "@/lib/i18n";

export function CaptionCount({
  caption,
  limit,
  className,
}: {
  caption: string;
  limit: number | null;
  className: string;
}) {
  const { t } = useI18n();
  const count = codePointLength(caption);
  return (
    <span
      className={cn(className, limit !== null && count >= limit && "text-red")}
      title={limit === null ? t("Character limit unavailable") : undefined}
    >
      {t("{count}/{limit} characters", { count, limit: limit ?? "—" })}
    </span>
  );
}
