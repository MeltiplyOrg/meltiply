import { Input } from "@meltiply/ui/input";
import { useI18n } from "@/lib/i18n";

export function SelectAllPostsRow({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  onChange: () => void;
}) {
  const { t } = useI18n();
  return (
    <label className="mb-3 flex items-center gap-2 text-xs text-ink-3 pointer-coarse:min-h-11">
      <Input
        type="checkbox"
        aria-label={t("Select all visible posts")}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
      />
      {t("Select all posts")}
    </label>
  );
}
