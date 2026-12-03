import type React from "react";
import { useId } from "react";
import { Input } from "@meltiply/ui/input";
import { Switch } from "@meltiply/ui/switch";
import type { PostTargetInput, TikTokPrivacyLevel, TikTokPublishingRequirements } from "@/types";
import {
  defineProviderDescriptor,
  ProviderPanel,
  type MediaKinds,
  type ProviderEditorProps,
  type ProviderValidationContext,
} from "./provider-descriptor";
import { SelectControl, SwitchRow } from "./provider-fields";
import { TikTokDisclosure, TikTokTerms } from "./tiktok-disclosure";
import {
  disclosesContent,
  type TikTokComposerSettings,
  type TikTokFieldProps,
} from "./tiktok-types";

type EditorProps = ProviderEditorProps<TikTokComposerSettings>;

function TikTokMethodFields({
  settings: tt,
  update,
  t,
  fieldId,
  requirements,
  photo,
}: TikTokFieldProps & { requirements: TikTokPublishingRequirements | null; photo: boolean }) {
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${fieldId}-mode`} className="text-xs font-medium text-ink-3">
          {t("Publishing method")}
        </label>
        <SelectControl
          id={`${fieldId}-mode`}
          value={tt.post_mode ?? "direct"}
          onChange={(value) => update("post_mode", value)}
          options={[
            ["direct", t("Direct post")],
            ["inbox", t("Send to TikTok inbox")],
          ]}
        />
        {tt.post_mode === "inbox" && (
          <p className="text-xs text-ink-3">
            {t(
              "Finish this draft in the TikTok app. Sending to the inbox is not publication. Video captions, visibility, and interactions are chosen in TikTok.",
            )}
          </p>
        )}
      </div>
      {requirements && (
        <p className="text-xs text-ink-2">
          {t("Posting as {name}", { name: requirements.creator.display_name })}
        </p>
      )}
      {(tt.post_mode !== "inbox" || photo) && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${fieldId}-title`} className="text-xs font-medium text-ink-3">
            {t("Post Title (optional, max 90 characters)")}
          </label>
          <Input
            id={`${fieldId}-title`}
            placeholder={t("TikTok post title...")}
            value={tt.title ?? ""}
            onChange={(event) => update("title", event.target.value)}
            maxLength={90}
          />
        </div>
      )}
      {tt.post_mode === "inbox" && photo && (
        <label className="flex min-h-12 items-center justify-between gap-3 text-xs text-ink-3">
          {t("AI Generated")}
          <Switch
            checked={tt.is_ai_generated ?? false}
            onCheckedChange={(value) => update("is_ai_generated", value)}
          />
        </label>
      )}
    </>
  );
}

function interactionToggles(
  tt: Partial<TikTokComposerSettings>,
  requirements: TikTokPublishingRequirements | null,
  photo: boolean,
  t: EditorProps["t"],
) {
  return [
    {
      field: "comment",
      label: t("Comments"),
      checked: tt.comment ?? false,
      disabled: !requirements?.comment_allowed,
      visible: true,
    },
    {
      field: "duet",
      label: t("Duet"),
      checked: tt.duet ?? false,
      disabled: !requirements?.duet_allowed,
      visible: !photo,
    },
    {
      field: "stitch",
      label: t("Stitch"),
      checked: tt.stitch ?? false,
      disabled: !requirements?.stitch_allowed,
      visible: !photo,
    },
    {
      field: "is_ai_generated",
      label: t("AI Generated"),
      checked: tt.is_ai_generated ?? false,
      disabled: false,
      visible: true,
    },
  ].filter((toggle) => toggle.visible);
}

function TikTokDirectFields({
  settings: tt,
  update,
  t,
  fieldId,
  requirements,
  photo,
}: TikTokFieldProps & { requirements: TikTokPublishingRequirements | null; photo: boolean }) {
  const disclose = disclosesContent(tt);
  const privacyLabels: Record<TikTokPrivacyLevel, string> = {
    PUBLIC_TO_EVERYONE: t("Public to Everyone"),
    MUTUAL_FOLLOW_FRIENDS: t("Friends Only"),
    FOLLOWER_OF_CREATOR: t("Followers"),
    SELF_ONLY: t("Private (Self Only)"),
  };
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${fieldId}-privacy`} className="text-xs font-medium text-ink-3">
          {t("Privacy Level")}
        </label>
        <SelectControl
          id={`${fieldId}-privacy`}
          value={
            tt.privacy_level && requirements?.privacy_levels.includes(tt.privacy_level)
              ? tt.privacy_level
              : ""
          }
          onChange={(value) => update("privacy_level", value)}
          disabled={!requirements}
          placeholder={t("Select privacy")}
          options={(requirements?.privacy_levels ?? []).map(
            (level) =>
              [
                level,
                privacyLabels[level],
                disclose && tt.brand_content === true && level === "SELF_ONLY",
              ] as const,
          )}
        />
      </div>
      <div className="grid grid-cols-1 gap-x-6 @sm:grid-cols-2">
        {interactionToggles(tt, requirements, photo, t).map((toggle) => (
          <label
            key={toggle.field}
            htmlFor={`${fieldId}-${toggle.field}`}
            className="flex min-h-12 min-w-0 cursor-pointer items-center justify-between gap-3 py-2 has-[:disabled]:cursor-not-allowed"
          >
            <span className="min-w-0 text-xs font-medium text-ink">{toggle.label}</span>
            <Switch
              id={`${fieldId}-${toggle.field}`}
              checked={toggle.checked && !toggle.disabled}
              disabled={toggle.disabled}
              onCheckedChange={(checked) => update(toggle.field, checked)}
            />
          </label>
        ))}
      </div>
      {photo && (
        <SwitchRow
          id={`${fieldId}-auto-music`}
          label={t("Automatically add recommended music")}
          checked={tt.auto_add_music ?? false}
          onChange={(checked) => update("auto_add_music", checked)}
        />
      )}
    </>
  );
}

function TikTokEditor({
  channelName,
  settings,
  update,
  requirements,
  mediaKinds,
  t,
}: EditorProps): React.ReactElement {
  const fieldId = useId();
  const photo = mediaKinds.includes("image");
  const fields = { settings, update, t, fieldId };
  return (
    <ProviderPanel channelName={channelName} t={t}>
      <TikTokMethodFields {...fields} requirements={requirements} photo={photo} />
      {settings.post_mode !== "inbox" && (
        <>
          <TikTokDirectFields {...fields} requirements={requirements} photo={photo} />
          <TikTokDisclosure {...fields} />
        </>
      )}
      <TikTokTerms settings={settings} t={t} />
    </ProviderPanel>
  );
}

function interactionOptions(
  tt: Partial<TikTokComposerSettings>,
  requirements: TikTokPublishingRequirements | null,
  photo: boolean,
  publishing: boolean,
) {
  return {
    allow_comment: (!publishing || requirements?.comment_allowed === true) && (tt.comment ?? false),
    allow_duet:
      !photo && (!publishing || requirements?.duet_allowed === true) && (tt.duet ?? false),
    allow_stitch:
      !photo && (!publishing || requirements?.stitch_allowed === true) && (tt.stitch ?? false),
  };
}

function disclosureOptions(tt: Partial<TikTokComposerSettings>) {
  const disclose = disclosesContent(tt);
  return {
    brand_content: disclose && (tt.brand_content ?? false),
    brand_organic: disclose && (tt.brand_organic ?? false),
    disclose_commercial_content: disclose,
  };
}

function applyTarget(
  target: PostTargetInput,
  tt: Partial<TikTokComposerSettings>,
  mediaKinds: MediaKinds,
  requirements: TikTokPublishingRequirements | null,
  purpose: "draft" | "publication",
): void {
  const title = tt.title?.trim();
  if (title) target.title_override = title;
  const photo = mediaKinds.includes("image");
  target.provider_options = {
    tiktok: {
      ...(tt.post_mode ? { post_mode: tt.post_mode } : {}),
      ...(tt.privacy_level ? { privacy_level: tt.privacy_level } : {}),
      ...interactionOptions(tt, requirements, photo, purpose === "publication"),
      ...(photo ? { auto_add_music: tt.auto_add_music ?? false } : {}),
      ...disclosureOptions(tt),
      is_ai_generated: tt.is_ai_generated ?? false,
      music_usage_confirmed: true,
    },
  };
}

function readTarget(target: PostTargetInput): Partial<TikTokComposerSettings> {
  const options = target.provider_options?.tiktok;
  if (!options) return {};
  return {
    title: target.title_override ?? undefined,
    post_mode: options.post_mode,
    privacy_level: options.privacy_level,
    comment: options.allow_comment,
    duet: options.allow_duet,
    stitch: options.allow_stitch,
    auto_add_music: options.auto_add_music,
    brand_content: options.brand_content,
    brand_organic: options.brand_organic,
    is_ai_generated: options.is_ai_generated,
    disclose:
      options.disclose_commercial_content ?? (options.brand_content || options.brand_organic),
  };
}

function validate({
  channelName,
  settings: tt,
  requirements,
  t,
}: ProviderValidationContext<TikTokComposerSettings>): string[] {
  const errors: string[] = [];
  if (tt.post_mode === "inbox") return [];
  const disclose = disclosesContent(tt);
  if (!requirements) {
    errors.push(
      t("{name}: load TikTok creator information before publishing.", { name: channelName }),
    );
  }
  if (disclose && !tt.brand_content && !tt.brand_organic) {
    errors.push(t("Choose your brand, branded content, or both."));
  }
  if (disclose && tt.brand_content && tt.privacy_level === "SELF_ONLY") {
    errors.push(t("Branded content cannot be private."));
  }
  if (!tt.privacy_level) {
    errors.push(t("{name}: choose a TikTok privacy level.", { name: channelName }));
  }
  if (requirements) {
    if (tt.privacy_level && !requirements.privacy_levels.includes(tt.privacy_level)) {
      errors.push(
        t("{name}: the selected privacy level is not available for this creator.", {
          name: channelName,
        }),
      );
    }
  }
  return errors;
}

export const tiktokDescriptor = defineProviderDescriptor<TikTokComposerSettings>({
  providers: ["tiktok", "tiktok-business"],
  usesRequirements: true,
  read: (settings) => settings,
  Editor: TikTokEditor,
  applyTarget,
  readTarget,
  validate,
  contentRules: (tt, { platform, mediaKinds }) => ({
    captionLimit:
      platform === "tiktok" && tt.post_mode !== "inbox" && mediaKinds.includes("video")
        ? 2_200
        : undefined,
  }),
});
