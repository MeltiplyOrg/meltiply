import type React from "react";
import { useId } from "react";
import type { PostTargetInput } from "@/types";
import { InstagramContentFields } from "./instagram-content-fields";
import {
  defineProviderDescriptor,
  ProviderPanel,
  type ProviderEditorProps,
  type ProviderValidationContext,
} from "./provider-descriptor";
import { SelectControl, SwitchRow } from "./provider-fields";

type InstagramComposerSettings = NonNullable<
  NonNullable<PostTargetInput["provider_options"]>["instagram"]
>;
type EditorProps = ProviderEditorProps<InstagramComposerSettings>;

function InstagramTrialFields({
  settings: instagram,
  update,
  t,
  fieldId,
}: Pick<EditorProps, "settings" | "update" | "t"> & { fieldId: string }) {
  return (
    <div className="flex flex-col gap-2 rounded-control border border-line p-3">
      <SwitchRow
        id={`${fieldId}-trial`}
        label={t("Trial Reel")}
        checked={instagram.trial_reel ?? false}
        onChange={(checked) => update("trial_reel", checked)}
      />
      <p className="text-xs text-ink-3">
        {t("Trial Reels are shown to non-followers first; you can graduate them later.")}
      </p>
      {instagram.trial_reel && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${fieldId}-graduation`} className="text-xs font-medium text-ink-3">
            {t("Graduation")}
          </label>
          <SelectControl
            id={`${fieldId}-graduation`}
            value={instagram.trial_graduation ?? "manual"}
            onChange={(value) => update("trial_graduation", value)}
            options={[
              ["manual", t("Graduate manually")],
              ["performance", t("Graduate automatically when it performs well")],
            ]}
          />
        </div>
      )}
    </div>
  );
}

function InstagramEditor({
  channelName,
  settings: instagram,
  update,
  updateMany,
  mediaKinds,
  t,
}: EditorProps): React.ReactElement {
  const fieldId = useId();
  const single = mediaKinds.length === 1;
  const hasVideo = mediaKinds.includes("video");
  const postType = instagram.post_type ?? "";
  return (
    <ProviderPanel channelName={channelName} t={t}>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${fieldId}-post-type`} className="text-xs font-medium text-ink-3">
          {t("Post type")}
        </label>
        <SelectControl
          id={`${fieldId}-post-type`}
          value={postType}
          onChange={(value) =>
            updateMany({
              post_type: value,
              ...(value !== "reel" ? { trial_reel: false } : {}),
            })
          }
          placeholder={t("Choose the Instagram post type")}
          options={[
            ["feed", t("Feed")],
            ["reel", t("Reel"), !single || !hasVideo],
            ["story", t("Story"), !single],
          ]}
        />
        <p className="text-xs text-ink-3">
          {single
            ? t("Reels require one video; Stories require one image or video.")
            : t("Multiple attachments publish as one feed carousel.")}
        </p>
      </div>
      {postType === "reel" && (
        <InstagramTrialFields settings={instagram} update={update} t={t} fieldId={fieldId} />
      )}
      <InstagramContentFields
        settings={instagram}
        mediaKinds={mediaKinds}
        update={update}
        updateMany={updateMany}
        t={t}
      />
    </ProviderPanel>
  );
}

function applyTarget(target: PostTargetInput, instagram: Partial<InstagramComposerSettings>): void {
  if (instagram.post_type === "story") target.title_override = "";
  target.provider_options = {
    instagram: {
      ...(instagram.post_type ? { post_type: instagram.post_type } : {}),
      ...(instagram.content ? { content: instagram.content } : {}),
      ...(instagram.media_options ? { media_options: instagram.media_options } : {}),
      ...(instagram.trial_reel ? { trial_reel: true } : {}),
      ...(instagram.trial_reel && instagram.trial_graduation
        ? { trial_graduation: instagram.trial_graduation }
        : {}),
    },
  };
}

function readTarget(target: PostTargetInput): Partial<InstagramComposerSettings> {
  const options = target.provider_options?.instagram;
  if (!options) return {};
  return {
    post_type: options.post_type,
    content: options.content,
    media_options: options.media_options,
    trial_reel: options.trial_reel,
    trial_graduation: options.trial_graduation,
  };
}

function validate({
  channelName,
  settings: instagram,
  mediaKinds,
  t,
}: ProviderValidationContext<InstagramComposerSettings>): string[] {
  const errors: string[] = [];
  const single = mediaKinds.length === 1;
  const hasVideo = mediaKinds.includes("video");
  if (instagram.post_type === "reel" && (!single || !hasVideo)) {
    errors.push(t("{name}: Instagram Reels require exactly one video.", { name: channelName }));
  }
  if (instagram.post_type === "story" && !single) {
    errors.push(
      t("{name}: Instagram Stories require exactly one image or video.", { name: channelName }),
    );
  }
  if (instagram.post_type !== "reel" && instagram.trial_reel) {
    errors.push(t("{name}: a trial Reel must use the Reel post type.", { name: channelName }));
  }
  return errors;
}

export const instagramDescriptor = defineProviderDescriptor<InstagramComposerSettings>({
  providers: ["instagram"],
  read: (settings) => settings,
  Editor: InstagramEditor,
  applyTarget,
  readTarget,
  validate,
  contentRules: (instagram) => ({ captionless: instagram.post_type === "story" }),
});
