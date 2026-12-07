import { Input } from "@meltiply/ui/input";
import { Textarea } from "@meltiply/ui/textarea";
import { StyledRangeFields } from "./threads-range-fields";
import type { ThreadsFieldProps } from "./threads-types";

function PollFields({ settings, update, t }: ThreadsFieldProps) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 text-xs text-ink-3">
        {t("Poll options (two to four, up to 25 characters each)")}
      </legend>
      {(["option_a", "option_b", "option_c", "option_d"] as const).map((key, index) => (
        <label key={key} className="flex flex-col gap-1 text-xs text-ink-3">
          {t("Option {number}", { number: index + 1 })}
          <Input
            maxLength={25}
            value={settings.poll_attachment?.[key] ?? ""}
            onChange={(event) => {
              const poll = { option_a: "", option_b: "", ...settings.poll_attachment };
              if (!event.target.value && (key === "option_c" || key === "option_d"))
                delete poll[key];
              else poll[key] = event.target.value;
              update("poll_attachment", poll);
            }}
          />
        </label>
      ))}
    </fieldset>
  );
}

function LongTextFields({ settings, update, t }: ThreadsFieldProps) {
  const attachment = settings.text_attachment;
  return (
    <>
      <label className="flex flex-col gap-1 text-xs text-ink-3">
        {t("Long text (up to 10,000 characters)")}
        <Textarea
          rows={8}
          maxLength={10000}
          value={attachment?.plaintext ?? ""}
          onChange={(event) =>
            update("text_attachment", { ...attachment, plaintext: event.target.value })
          }
        />
      </label>
      <label className="flex flex-col gap-1 text-xs text-ink-3">
        {t("Long-text link (optional)")}
        <Input
          type="url"
          value={attachment?.link_attachment_url ?? ""}
          onChange={(event) =>
            update("text_attachment", {
              ...attachment,
              plaintext: attachment?.plaintext ?? "",
              link_attachment_url: event.target.value || undefined,
            })
          }
        />
      </label>
      <StyledRangeFields settings={settings} update={update} t={t} />
    </>
  );
}

export function ThreadsAttachmentFields({
  settings,
  update,
  t,
  method,
}: ThreadsFieldProps & { method: string }) {
  return (
    <>
      {method === "poll" && <PollFields settings={settings} update={update} t={t} />}
      {method === "gif" && (
        <label className="flex flex-col gap-1 text-xs text-ink-3">
          {t("GIPHY GIF ID")}
          <Input
            maxLength={200}
            value={settings.gif_attachment?.gif_id ?? ""}
            onChange={(event) =>
              update("gif_attachment", { provider: "GIPHY", gif_id: event.target.value })
            }
          />
        </label>
      )}
      {method === "long_text" && <LongTextFields settings={settings} update={update} t={t} />}
    </>
  );
}
