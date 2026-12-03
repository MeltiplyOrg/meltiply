import type React from "react";
import { useId } from "react";
import { Input } from "@meltiply/ui/input";
import type { YoutubeSettings } from "@/api/types";
import {
  defineProviderDescriptor,
  ProviderPanel,
  type ProviderEditorProps,
  type ProviderValidationContext,
} from "./provider-descriptor";
import { SelectControl } from "./provider-fields";
import type { PostTargetInput } from "@/types";

interface YouTubeComposerSettings extends YoutubeSettings {
  post_type?: "video" | "live";
}
type EditorProps = ProviderEditorProps<YouTubeComposerSettings>;
type FieldProps = Pick<EditorProps, "settings" | "update" | "t"> & { fieldId: string };

function YoutubeTextFields({ settings: yt, update, t, fieldId }: FieldProps) {
  const tagsString = (yt.tags ?? []).map((tag) => tag.label).join(", ");
  const handleTagsChange = (val: string) => {
    const parsed = val
      .split(",")
      .map((s: string) => s.trim())
      .filter(Boolean)
      .map((tag: string) => ({ value: tag, label: tag }));
    update("tags", parsed);
  };
  return (
    <>
      <div className="flex flex-col gap-1.5 sm:col-span-2">
        <label htmlFor={`${fieldId}-title`} className="text-xs font-medium text-ink-3">
          {t("Video Title (required, 2-100 characters)")}
        </label>
        <Input
          id={`${fieldId}-title`}
          placeholder={t("Enter YouTube title...")}
          value={yt.title ?? ""}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => update("title", e.target.value)}
          maxLength={100}
        />
        <span className="text-(length:--font-size-micro) text-ink-3 self-end">
          {(yt.title ?? "").length}/100
        </span>
      </div>

      <div className="flex flex-col gap-1.5 sm:col-span-2">
        <label htmlFor={`${fieldId}-tags`} className="text-xs font-medium text-ink-3">
          {t("Tags (comma separated, max 500 chars combined)")}
        </label>
        <Input
          id={`${fieldId}-tags`}
          placeholder={t("tech, tutorial, social media")}
          value={tagsString}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => handleTagsChange(e.target.value)}
        />
      </div>
    </>
  );
}

function YoutubeAudienceFields({ settings: yt, update, t, fieldId }: FieldProps) {
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${fieldId}-visibility`} className="text-xs font-medium text-ink-3">
          {t("Visibility")}
        </label>
        <SelectControl
          id={`${fieldId}-visibility`}
          value={yt.type ?? ""}
          placeholder={t("Choose visibility")}
          onChange={(value) => update("type", value)}
          options={[
            ["public", t("Public")],
            ["unlisted", t("Unlisted")],
            ["private", t("Private")],
          ]}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${fieldId}-audience`} className="text-xs font-medium text-ink-3">
          {t("Made for kids")}
        </label>
        <SelectControl
          id={`${fieldId}-audience`}
          value={yt.selfDeclaredMadeForKids ?? ""}
          placeholder={t("Choose an audience")}
          onChange={(value) => update("selfDeclaredMadeForKids", value)}
          options={[
            ["yes", t("Yes, made for kids")],
            ["no", t("No, not made for kids")],
          ]}
        />
      </div>
    </>
  );
}

function YoutubeEditor({ channelName, settings: yt, update, t }: EditorProps): React.ReactElement {
  const fieldId = useId();
  return (
    <ProviderPanel channelName={channelName} t={t}>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="flex flex-col gap-1.5 sm:col-span-2">
          <label htmlFor={`${fieldId}-method`} className="text-xs font-medium text-ink-3">
            {t("Publishing method")}
          </label>
          <SelectControl
            id={`${fieldId}-method`}
            value={yt.post_type ?? "video"}
            onChange={(value) => update("post_type", value)}
            options={[
              ["video", t("Video or Short")],
              ["live", t("Live broadcast")],
            ]}
          />
          {yt.post_type === "live" && (
            <p className="text-xs text-ink-3">
              {t(
                "Requires an external encoder. After delivery, open the Post to retrieve RTMPS credentials and start streaming. Do not attach an Asset.",
              )}
            </p>
          )}
        </div>
        <YoutubeTextFields settings={yt} update={update} t={t} fieldId={fieldId} />
        <YoutubeAudienceFields settings={yt} update={update} t={t} fieldId={fieldId} />
      </div>
    </ProviderPanel>
  );
}

function applyTarget(target: PostTargetInput, yt: Partial<YouTubeComposerSettings>): void {
  const title = yt.title?.trim();
  if (title) target.title_override = title;
  const tags = (yt.tags ?? []).map((tag) => tag.label).filter(Boolean);
  if (tags.length > 0) target.hashtags = tags;
  target.provider_options = {
    youtube: {
      ...(yt.post_type ? { post_type: yt.post_type } : {}),
      ...(yt.selfDeclaredMadeForKids !== undefined
        ? { made_for_kids: yt.selfDeclaredMadeForKids === "yes" }
        : {}),
      ...(yt.type ? { privacy_status: yt.type } : {}),
    },
  };
}

function readTarget(target: PostTargetInput): Partial<YouTubeComposerSettings> {
  const hashtags = target.hashtags ?? [];
  const options = target.provider_options?.youtube;
  return {
    post_type: options?.post_type,
    title: target.title_override ?? undefined,
    tags: hashtags.map((tag) => ({ value: tag, label: tag })),
    type: options?.privacy_status,
    selfDeclaredMadeForKids:
      options?.made_for_kids !== undefined ? (options.made_for_kids ? "yes" : "no") : undefined,
  };
}

function validate({
  channelName,
  settings: yt,
  capability,
  t,
}: ProviderValidationContext<YouTubeComposerSettings>): string[] {
  const errors: string[] = [];
  const title = (yt.title ?? "").trim();
  if (title.length < 2 || title.length > 100) {
    errors.push(
      t("{name}: YouTube requires a video title between 2 and 100 characters.", {
        name: channelName,
      }),
    );
  }
  if (yt.selfDeclaredMadeForKids === undefined) {
    errors.push(t("{name}: choose whether this video is made for kids.", { name: channelName }));
  }
  if (!yt.type) {
    errors.push(t("{name}: choose a YouTube visibility.", { name: channelName }));
  }
  const tags = yt.tags ?? [];
  const maxHashtags = capability?.max_hashtags ?? 30;
  if (tags.length > maxHashtags) {
    errors.push(
      t("{name}: use no more than {limit} tags.", { name: channelName, limit: maxHashtags }),
    );
  }
  const combinedTagLength = tags.map((tag) => tag.label).join(",").length;
  if (combinedTagLength > 500) {
    errors.push(
      t("{name}: YouTube tags cannot exceed 500 characters combined.", { name: channelName }),
    );
  }
  return errors;
}

export const youtubeDescriptor = defineProviderDescriptor<YouTubeComposerSettings>({
  providers: ["youtube"],
  read: (settings) => settings,
  Editor: YoutubeEditor,
  applyTarget,
  readTarget,
  validate,
  contentRules: (yt) => ({
    hostsContent: yt.post_type === "live",
    mediaOptional: yt.post_type === "live",
  }),
});
