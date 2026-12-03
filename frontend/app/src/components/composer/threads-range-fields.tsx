import { Input } from "@meltiply/ui/input";
import { Button } from "@meltiply/ui/button";
import { Switch } from "@meltiply/ui/switch";
import type { ThreadsComposerSettings, ThreadsFieldProps } from "./threads-types";

type StyledRange = NonNullable<
  NonNullable<ThreadsComposerSettings["text_attachment"]>["text_with_styling_info"]
>[number];

function RangeInputs({
  span,
  t,
  onChange,
}: {
  span: { offset: number; length: number };
  t: ThreadsFieldProps["t"];
  onChange: (field: "offset" | "length", value: number) => void;
}) {
  return (["offset", "length"] as const).map((field) => (
    <label key={field} className="flex flex-col gap-1 text-xs text-ink-3">
      {field === "offset" ? t("Start offset") : t("Length")}
      <Input
        type="number"
        min={field === "offset" ? 0 : 1}
        value={span[field]}
        onChange={(event) => onChange(field, Number(event.target.value))}
      />
    </label>
  ));
}

function StyledRange({
  settings,
  update,
  t,
  span,
  index,
}: ThreadsFieldProps & { span: StyledRange; index: number }) {
  const attachment = settings.text_attachment;
  const updateRanges = (ranges: StyledRange[] | undefined) =>
    update("text_attachment", { ...attachment, text_with_styling_info: ranges });
  const patchRange = (patch: (item: StyledRange) => StyledRange) =>
    updateRanges(
      attachment?.text_with_styling_info?.map((item, position) =>
        position === index ? patch(item) : item,
      ),
    );
  return (
    <fieldset className="grid grid-cols-2 gap-2 rounded-control border border-line p-3">
      <legend className="text-xs text-ink-3">
        {t("Styled text range {number}", { number: index + 1 })}
      </legend>
      <RangeInputs
        span={span}
        t={t}
        onChange={(field, value) => patchRange((item) => ({ ...item, [field]: value }))}
      />
      <div className="col-span-2 flex flex-wrap gap-3">
        {(["bold", "italic", "highlight", "underline", "strikethrough"] as const).map((style) => (
          <label key={style} className="flex items-center gap-2 text-xs text-ink-3">
            <Switch
              checked={span.styling_info.includes(style)}
              onCheckedChange={(checked) =>
                patchRange((item) => ({
                  ...item,
                  styling_info: checked
                    ? [...item.styling_info, style]
                    : item.styling_info.filter((value) => value !== style),
                }))
              }
            />
            {style}
          </label>
        ))}
      </div>
      <Button
        variant="outline"
        className="col-span-2"
        onClick={() =>
          updateRanges(
            attachment?.text_with_styling_info?.filter((_, position) => position !== index),
          )
        }
      >
        {t("Remove range")}
      </Button>
    </fieldset>
  );
}

export function StyledRangeFields({ settings, update, t }: ThreadsFieldProps) {
  const attachment = settings.text_attachment;
  return (
    <>
      {(attachment?.text_with_styling_info ?? []).map((span, index) => (
        <StyledRange
          key={index}
          settings={settings}
          update={update}
          t={t}
          span={span}
          index={index}
        />
      ))}
      <Button
        variant="outline"
        disabled={!attachment?.plaintext || (attachment.text_with_styling_info?.length ?? 0) >= 100}
        onClick={() =>
          update("text_attachment", {
            ...attachment,
            text_with_styling_info: [
              ...(attachment?.text_with_styling_info ?? []),
              { offset: 0, length: 1, styling_info: ["bold"] },
            ],
          })
        }
      >
        {t("Add styled range")}
      </Button>
    </>
  );
}

export function CaptionSpoilerFields({ settings, update, t }: ThreadsFieldProps) {
  return (
    <>
      {(settings.text_entities ?? []).map((span, index) => (
        <fieldset
          key={index}
          className="grid grid-cols-2 gap-2 rounded-control border border-line p-3"
        >
          <legend className="text-xs text-ink-3">
            {t("Caption spoiler {number}", { number: index + 1 })}
          </legend>
          <RangeInputs
            span={span}
            t={t}
            onChange={(field, value) =>
              update(
                "text_entities",
                settings.text_entities?.map((item, position) =>
                  position === index ? { ...item, [field]: value } : item,
                ),
              )
            }
          />
          <Button
            variant="outline"
            className="col-span-2"
            onClick={() =>
              update(
                "text_entities",
                settings.text_entities?.filter((_, position) => position !== index),
              )
            }
          >
            {t("Remove range")}
          </Button>
        </fieldset>
      ))}
      <Button
        variant="outline"
        disabled={(settings.text_entities?.length ?? 0) >= 10}
        onClick={() =>
          update("text_entities", [
            ...(settings.text_entities ?? []),
            { entity_type: "SPOILER", offset: 0, length: 1 },
          ])
        }
      >
        {t("Add caption spoiler")}
      </Button>
    </>
  );
}
