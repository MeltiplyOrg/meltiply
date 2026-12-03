import { ChevronRight } from "lucide-react";
import { Button } from "@meltiply/ui/button";
import { Input } from "@meltiply/ui/input";
import { cn } from "@meltiply/ui/utils";
import type { ProviderSettings } from "./provider-descriptor";
import { SelectControl } from "./provider-fields";
import type { ThreadsFieldProps } from "./threads-types";

type AccountFieldProps = ThreadsFieldProps & {
  updateMany: (patch: ProviderSettings) => void;
  id: string;
};

function crossShareValue(settings: AccountFieldProps["settings"]): string {
  if (settings.crossreshare_to_ig_dark_mode) return "dark";
  return settings.crossreshare_to_ig ? "light" : "off";
}

function AccountFields({ settings, update, updateMany, t, id }: AccountFieldProps) {
  return (
    <div id={`${id}-account-options`} className="mt-2 flex flex-col gap-3">
      <p>
        {t(
          "Location and Instagram cross-sharing require their optional permissions. Country restrictions require an eligible Threads account. The provider may reject unavailable features.",
        )}
      </p>
      <label className="flex flex-col gap-1">
        {t("Location ID")}
        <Input
          value={settings.location_id ?? ""}
          onChange={(event) => update("location_id", event.target.value || undefined)}
        />
      </label>
      <label className="flex flex-col gap-1">
        {t("Allowed country codes (comma separated)")}
        <Input
          value={settings.allowlisted_country_codes?.join(", ") ?? ""}
          onChange={(event) =>
            update(
              "allowlisted_country_codes",
              event.target.value
                ? event.target.value
                    .toUpperCase()
                    .split(",")
                    .map((value) => value.trim())
                : undefined,
            )
          }
        />
      </label>
      <label htmlFor={`${id}-cross`}>{t("Share to Instagram Story")}</label>
      <SelectControl
        id={`${id}-cross`}
        value={crossShareValue(settings)}
        onChange={(value) =>
          updateMany({
            crossreshare_to_ig: value === "light",
            crossreshare_to_ig_dark_mode: value === "dark",
          })
        }
        options={[
          ["off", t("Off")],
          ["light", t("Light")],
          ["dark", t("Dark")],
        ]}
      />
    </div>
  );
}

export function ThreadsAccountOptions({
  open,
  onToggle,
  ...fields
}: AccountFieldProps & { open: boolean; onToggle: () => void }) {
  const { id, t } = fields;
  return (
    <div className="text-xs text-ink-3">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-expanded={open}
        aria-controls={`${id}-account-options`}
        onClick={onToggle}
        className="-ml-2 justify-start gap-1.5 px-2 text-xs font-medium text-ink-3 hover:text-ink"
      >
        <ChevronRight
          className={cn("size-3.5 transition-transform", open && "rotate-90")}
          aria-hidden="true"
        />
        {t("Account-gated options")}
      </Button>
      {open && <AccountFields {...fields} />}
    </div>
  );
}
