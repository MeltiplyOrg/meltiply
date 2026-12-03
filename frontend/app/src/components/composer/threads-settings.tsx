import type React from "react";
import { useId, useState } from "react";
import { Input } from "@meltiply/ui/input";
import { Textarea } from "@meltiply/ui/textarea";
import { Switch } from "@meltiply/ui/switch";
import {
  defineProviderDescriptor,
  ProviderPanel,
  type ProviderEditorProps,
} from "./provider-descriptor";
import { SelectControl } from "./provider-fields";
import { ThreadsAccountOptions } from "./threads-account-options";
import { ThreadsAttachmentFields } from "./threads-attachment-fields";
import { CaptionSpoilerFields } from "./threads-range-fields";
import type { ThreadsComposerSettings, ThreadsFieldProps } from "./threads-types";

type EditorProps = ProviderEditorProps<ThreadsComposerSettings>;
type ThreadsMethod = NonNullable<ThreadsComposerSettings["post_type"]>;

function threadsMethod(settings: Partial<ThreadsComposerSettings>): ThreadsMethod {
  return (
    settings.post_type ??
    (settings.repost_id
      ? "repost"
      : settings.poll_attachment
        ? "poll"
        : settings.text_attachment
          ? "long_text"
          : settings.gif_attachment
            ? "gif"
            : settings.is_ghost_post
              ? "ghost"
              : settings.quote_post_id
                ? "quote"
                : settings.reply_to_id
                  ? "reply"
                  : "post")
  );
}

function threadsTargetOptions(
  settings: Partial<ThreadsComposerSettings>,
  mediaKinds: readonly ("image" | "video")[],
  purpose: "draft" | "publication",
): ThreadsComposerSettings {
  const method = threadsMethod(settings);
  if (method === "repost")
    return {
      post_type: method,
      ...(settings.repost_id !== undefined ? { repost_id: settings.repost_id } : {}),
    };
  const {
    post_type: _method,
    repost_id: _repost,
    poll_attachment,
    text_attachment,
    gif_attachment,
    is_ghost_post: _ghost,
    quote_post_id,
    reply_to_id,
    alt_text,
    is_spoiler_media,
    ...common
  } = settings;
  return {
    ...common,
    post_type: method,
    ...(purpose === "draft" || mediaKinds.length ? { alt_text, is_spoiler_media } : {}),
    ...(method === "poll" && poll_attachment ? { poll_attachment } : {}),
    ...(method === "long_text" && text_attachment ? { text_attachment } : {}),
    ...(method === "gif" && gif_attachment ? { gif_attachment } : {}),
    ...(method === "ghost" ? { is_ghost_post: true } : {}),
    ...(method === "quote" && quote_post_id ? { quote_post_id } : {}),
    ...(method === "reply" && reply_to_id ? { reply_to_id } : {}),
  };
}

function sourceField(method: ThreadsMethod) {
  if (method === "quote") return "quote_post_id";
  if (method === "reply") return "reply_to_id";
  return "repost_id";
}

function ThreadsMethodFields({
  settings,
  update,
  t,
  id,
  method,
}: ThreadsFieldProps & { id: string; method: ThreadsMethod }) {
  return (
    <>
      <label htmlFor={`${id}-method`} className="text-xs font-medium text-ink-3">
        {t("Publishing method")}
      </label>
      <SelectControl
        id={`${id}-method`}
        value={method}
        onChange={(value) => update("post_type", value)}
        options={[
          ["post", t("Text, image, video, or carousel")],
          ["poll", t("Poll")],
          ["long_text", t("Long-text attachment")],
          ["gif", t("GIF")],
          ["ghost", t("24-hour ghost Post")],
          ["quote", t("Quote a Post")],
          ["reply", t("Reply to a Post")],
          ["repost", t("Repost")],
        ]}
      />
      {["quote", "reply", "repost"].includes(method) && (
        <label className="flex flex-col gap-1.5 text-xs text-ink-3">
          {t("Source Threads Post ID")}
          <Input
            maxLength={200}
            value={settings[sourceField(method)] ?? ""}
            onChange={(event) => update(sourceField(method), event.target.value)}
          />
        </label>
      )}
    </>
  );
}

function ThreadsTextFields({
  settings,
  update,
  t,
  method,
  hasMedia,
}: ThreadsFieldProps & { method: ThreadsMethod; hasMedia: boolean }) {
  return (
    <>
      {!hasMedia && method === "post" && (
        <label className="flex flex-col gap-1 text-xs text-ink-3">
          {t("Link attachment (optional)")}
          <Input
            type="url"
            value={settings.link_attachment ?? ""}
            onChange={(event) => update("link_attachment", event.target.value || undefined)}
          />
        </label>
      )}
      <label className="flex flex-col gap-1 text-xs text-ink-3">
        {t("Topic tag (optional)")}
        <Input
          maxLength={50}
          value={settings.topic_tag ?? ""}
          onChange={(event) => update("topic_tag", event.target.value || undefined)}
        />
      </label>
      {hasMedia && (
        <label className="flex flex-col gap-1 text-xs text-ink-3">
          {t("Media alt text")}
          <Textarea
            maxLength={1000}
            value={settings.alt_text ?? ""}
            onChange={(event) => update("alt_text", event.target.value || undefined)}
          />
        </label>
      )}
    </>
  );
}

function ThreadsReplyFields({
  settings,
  update,
  t,
  id,
  hasMedia,
}: ThreadsFieldProps & { id: string; hasMedia: boolean }) {
  const toggleLabels = {
    is_made_with_ai: t("AI Generated"),
    enable_reply_approvals: t("Approve replies"),
    is_spoiler_media: t("Hide media behind a spoiler"),
  };
  return (
    <>
      <label htmlFor={`${id}-replies`} className="text-xs text-ink-3">
        {t("Who can reply")}
      </label>
      <SelectControl
        id={`${id}-replies`}
        value={settings.reply_control ?? "everyone"}
        onChange={(value) => update("reply_control", value)}
        options={[
          "everyone",
          "accounts_you_follow",
          "mentioned_only",
          "parent_post_author_only",
          "followers_only",
        ].map((value) => [value, value] as const)}
      />
      {(
        [
          "is_made_with_ai",
          "enable_reply_approvals",
          ...(hasMedia ? ["is_spoiler_media" as const] : []),
        ] as const
      ).map((field) => (
        <label
          key={field}
          className="flex min-h-12 items-center justify-between gap-3 text-xs text-ink-3"
        >
          {toggleLabels[field]}
          <Switch
            checked={settings[field] ?? false}
            onCheckedChange={(value) => update(field, value)}
          />
        </label>
      ))}
    </>
  );
}

function ThreadsEditor({
  channelName,
  settings,
  update,
  updateMany,
  mediaKinds,
  t,
}: EditorProps): React.ReactElement {
  const id = useId();
  const [accountOptionsOpen, setAccountOptionsOpen] = useState(false);
  const method = threadsMethod(settings);
  const hasMedia = mediaKinds.length > 0;
  const fields = { settings, update, t };
  return (
    <ProviderPanel channelName={channelName} t={t}>
      <ThreadsMethodFields {...fields} id={id} method={method} />
      {method === "repost" ? (
        <p className="text-xs text-ink-3">
          {t(
            "A repost uses only the source Post. Remove the caption, signature, and selected Assets for this Channel.",
          )}
        </p>
      ) : (
        <>
          {["poll", "long_text", "gif", "ghost"].includes(method) && (
            <p className="text-xs text-ink-3">
              {t(
                "This method requires no attached Assets. Keep the main caption within 500 characters.",
              )}
            </p>
          )}
          <ThreadsAttachmentFields {...fields} method={method} />
          <ThreadsTextFields {...fields} method={method} hasMedia={hasMedia} />
          <ThreadsReplyFields {...fields} id={id} hasMedia={hasMedia} />
          <CaptionSpoilerFields {...fields} />
          <ThreadsAccountOptions
            {...fields}
            updateMany={updateMany}
            id={id}
            open={accountOptionsOpen}
            onToggle={() => setAccountOptionsOpen((current) => !current)}
          />
        </>
      )}
    </ProviderPanel>
  );
}

export const threadsDescriptor = defineProviderDescriptor<ThreadsComposerSettings>({
  providers: ["threads"],
  read: (settings) => settings,
  Editor: ThreadsEditor,
  applyTarget: (target, settings, mediaKinds, _requirements, purpose) => {
    target.provider_options = { threads: threadsTargetOptions(settings, mediaKinds, purpose) };
    if (settings.post_type === "repost" || settings.repost_id) target.title_override = "";
  },
  readTarget: (target) => target.provider_options?.threads ?? {},
  contentRules: (settings) => ({
    hostsContent: Boolean(
      settings.repost_id?.trim() ||
      settings.gif_attachment?.gif_id?.trim() ||
      settings.text_attachment?.plaintext?.trim(),
    ),
  }),
});
