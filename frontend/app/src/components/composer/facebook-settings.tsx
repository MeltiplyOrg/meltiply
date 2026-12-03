import type React from "react";
import { useId } from "react";
import { Input } from "@meltiply/ui/input";
import { Button } from "@meltiply/ui/button";
import type { PostTargetInput } from "@/types";
import {
  defineProviderDescriptor,
  ProviderPanel,
  type ProviderEditorProps,
} from "./provider-descriptor";
import { SelectControl } from "./provider-fields";

type FacebookComposerSettings = NonNullable<
  NonNullable<PostTargetInput["provider_options"]>["facebook"]
>;
type EditorProps = ProviderEditorProps<FacebookComposerSettings>;
type FieldProps = Pick<EditorProps, "settings" | "update" | "t">;

function FacebookLinkCard({
  settings,
  update,
  t,
  card,
  index,
}: FieldProps & {
  card: NonNullable<FacebookComposerSettings["link_cards"]>[number];
  index: number;
}) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-2 rounded-control border border-line p-3">
      <legend className="text-xs text-ink-3">
        {t("Link card {number}", { number: index + 1 })}
      </legend>
      {(["link", "picture", "name", "description"] as const).map((field) => (
        <label key={field} className="flex flex-col gap-1 text-xs text-ink-3">
          {
            {
              link: t("Destination URL"),
              picture: t("Image URL"),
              name: t("Title"),
              description: t("Description"),
            }[field]
          }
          <Input
            value={card[field] ?? ""}
            type={field === "link" || field === "picture" ? "url" : "text"}
            maxLength={2048}
            onChange={(event) =>
              update(
                "link_cards",
                settings.link_cards?.map((item, position) =>
                  position === index ? { ...item, [field]: event.target.value } : item,
                ),
              )
            }
          />
        </label>
      ))}
      <Button
        variant="outline"
        onClick={() =>
          update(
            "link_cards",
            settings.link_cards?.filter((_, position) => position !== index),
          )
        }
      >
        {t("Remove card")}
      </Button>
    </fieldset>
  );
}

function FacebookLinkFields({ settings, update, t, id }: FieldProps & { id: string }) {
  return (
    <div className="flex flex-col gap-3">
      <label htmlFor={`${id}-link`} className="text-xs font-medium text-ink-3">
        {t("Link (optional; no attached photos)")}
      </label>
      <Input
        id={`${id}-link`}
        type="url"
        value={settings.link ?? ""}
        onChange={(event) => update("link", event.target.value)}
        maxLength={2048}
      />
      {(settings.link_cards ?? []).map((card, index) => (
        <FacebookLinkCard
          key={index}
          settings={settings}
          update={update}
          t={t}
          card={card}
          index={index}
        />
      ))}
      <Button
        variant="outline"
        disabled={(settings.link_cards?.length ?? 0) >= 5}
        onClick={() =>
          update("link_cards", [...(settings.link_cards ?? []), { link: "", picture: "" }])
        }
      >
        {t("Add link card")}
      </Button>
      <p className="text-xs text-ink-3">
        {t(
          "A link carousel requires two to five cards and a main link. Photo posts use the ordered Assets instead.",
        )}
      </p>
    </div>
  );
}

const OPTIMIZATION_GOALS = [
  "AVG_TIME_WATCHED",
  "COMMENTS",
  "IMPRESSIONS",
  "IMPRESSIONS_UNIQUE",
  "LINK_CLICKS",
  "REACTIONS",
  "REELS_PLAYS",
  "SHARES",
  "VIDEO_VIEWS_60S",
] as const;

function FacebookAbTestFields({ settings, update, t, id }: FieldProps & { id: string }) {
  const test = settings.ab_test ?? {};
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-ink-3">
        {t(
          "Use two to four existing unpublished videos, including the control. This creates a native experiment, not a published winner. Do not attach Assets.",
        )}
      </p>
      <label className="flex flex-col gap-1 text-xs text-ink-3">
        {t("Experiment name")}
        <Input
          value={test.name ?? ""}
          maxLength={200}
          onChange={(event) => update("ab_test", { ...test, name: event.target.value })}
        />
      </label>
      <label className="flex flex-col gap-1 text-xs text-ink-3">
        {t("Video IDs (comma separated)")}
        <Input
          value={(test.experiment_video_ids ?? []).join(", ")}
          onChange={(event) =>
            update("ab_test", {
              ...test,
              experiment_video_ids: event.target.value.split(",").map((value) => value.trim()),
            })
          }
        />
      </label>
      <label className="flex flex-col gap-1 text-xs text-ink-3">
        {t("Control video ID")}
        <Input
          value={test.control_video_id ?? ""}
          onChange={(event) => update("ab_test", { ...test, control_video_id: event.target.value })}
        />
      </label>
      <label htmlFor={`${id}-goal`} className="text-xs text-ink-3">
        {t("Optimization goal")}
      </label>
      <SelectControl
        id={`${id}-goal`}
        value={test.optimization_goal ?? ""}
        onChange={(value) => update("ab_test", { ...test, optimization_goal: value })}
        placeholder={t("Choose a goal")}
        options={OPTIMIZATION_GOALS.map((goal) => [goal, goal] as const)}
      />
      <label className="flex flex-col gap-1 text-xs text-ink-3">
        {t("Duration in seconds (1,800–604,800)")}
        <Input
          type="number"
          min={1800}
          max={604800}
          value={test.duration_seconds ?? ""}
          onChange={(event) =>
            update("ab_test", {
              ...test,
              duration_seconds: event.target.value === "" ? undefined : Number(event.target.value),
            })
          }
        />
      </label>
    </div>
  );
}

function FacebookMethodNotes({ method, t }: { method: string; t: EditorProps["t"] }) {
  return (
    <>
      {method === "slideshow" && (
        <p className="text-xs text-ink-3">{t("Attach three to seven images in playback order.")}</p>
      )}
      {method === "live" && (
        <p className="text-xs text-ink-3">
          {t(
            "Requires an external encoder. After delivery, open the Post to retrieve RTMPS credentials and start streaming. Do not attach an Asset.",
          )}
        </p>
      )}
      {method === "story" && (
        <p className="text-xs text-ink-3">
          {t("Attach one photo or video. Stories do not accept a text caption.")}
        </p>
      )}
      <p className="text-xs text-ink-3">
        {t("Published Page content is public. Native drafts remain unpublished.")}
      </p>
    </>
  );
}

function FacebookEditor({
  channelName,
  settings,
  update,
  mediaKinds,
  t,
}: EditorProps): React.ReactElement {
  const id = useId();
  const method =
    settings.post_type ?? (mediaKinds.length === 1 && mediaKinds[0] === "video" ? "reel" : "feed");
  return (
    <ProviderPanel channelName={channelName} t={t}>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-method`} className="text-xs font-medium text-ink-3">
          {t("Publishing method")}
        </label>
        <SelectControl
          id={`${id}-method`}
          value={method}
          onChange={(value) => update("post_type", value)}
          options={[
            ["feed", t("Feed: text, link, or photos")],
            ["video", t("Regular video")],
            ["reel", t("Reel")],
            ["story", t("Story")],
            ["slideshow", t("Photo slideshow")],
            ["crosspost", t("Crosspost an existing video")],
            ["ab_test", t("Video A/B test")],
            ["live", t("Live broadcast")],
          ]}
        />
      </div>
      {!["story", "ab_test", "live"].includes(method) && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-delivery`} className="text-xs font-medium text-ink-3">
            {t("Delivery")}
          </label>
          <SelectControl
            id={`${id}-delivery`}
            value={settings.delivery_mode ?? "publish"}
            onChange={(value) => update("delivery_mode", value)}
            options={[
              ["publish", t("Publish publicly")],
              ["draft", t("Save a native Page draft")],
            ]}
          />
        </div>
      )}
      {method === "feed" && (
        <FacebookLinkFields settings={settings} update={update} t={t} id={id} />
      )}
      {method === "crosspost" && (
        <label className="flex flex-col gap-1.5 text-xs text-ink-3">
          {t("Source video ID (crossposting permission required)")}
          <Input
            value={settings.crossposted_video_id ?? ""}
            onChange={(event) => update("crossposted_video_id", event.target.value)}
            maxLength={200}
          />
        </label>
      )}
      {method === "ab_test" && (
        <FacebookAbTestFields settings={settings} update={update} t={t} id={id} />
      )}
      <FacebookMethodNotes method={method} t={t} />
    </ProviderPanel>
  );
}

function applyTarget(target: PostTargetInput, settings: Partial<FacebookComposerSettings>): void {
  const method = settings.post_type;
  if (method === "story") target.title_override = "";
  target.provider_options = {
    facebook: {
      ...(method ? { post_type: method } : {}),
      ...(settings.delivery_mode && !["story", "live", "ab_test"].includes(method ?? "")
        ? { delivery_mode: settings.delivery_mode }
        : {}),
      ...(method === "feed" || !method
        ? {
            ...(settings.link ? { link: settings.link } : {}),
            ...(settings.link_cards?.length ? { link_cards: settings.link_cards } : {}),
          }
        : {}),
      ...(method === "crosspost" && settings.crossposted_video_id
        ? { crossposted_video_id: settings.crossposted_video_id }
        : {}),
      ...(method === "ab_test" && settings.ab_test ? { ab_test: settings.ab_test } : {}),
    },
  };
}

export const facebookDescriptor = defineProviderDescriptor<FacebookComposerSettings>({
  providers: ["facebook"],
  read: (settings) => settings,
  Editor: FacebookEditor,
  applyTarget,
  readTarget: (target) => target.provider_options?.facebook ?? {},
  contentRules: (settings) => ({
    hostsContent:
      Boolean(settings.link?.trim()) ||
      ["crosspost", "ab_test", "live"].includes(settings.post_type ?? ""),
    captionless: settings.post_type === "story",
  }),
});
