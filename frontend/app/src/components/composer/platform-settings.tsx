import { useEffect } from "react";
import { Button } from "@meltiply/ui/button";
import { useSessionScope } from "@/hooks/use-session-scope";
import { usePlatformPublishingRequirements } from "@/lib/queries";
import { useI18n } from "@/lib/i18n";
import type { PlatformCapability, PostTargetInput, TikTokPublishingRequirements } from "@/types";
import { facebookDescriptor } from "./facebook-settings";
import { instagramDescriptor } from "./instagram-settings";
import type { ProviderDescriptor, ProviderSettings } from "./provider-descriptor";
import { threadsDescriptor } from "./threads-settings";
import { tiktokDescriptor } from "./tiktok-settings";
import { youtubeDescriptor } from "./youtube-settings";

export type PostTargetDraft = PostTargetInput;

const PROVIDER_DESCRIPTORS: readonly ProviderDescriptor[] = [
  youtubeDescriptor,
  tiktokDescriptor,
  instagramDescriptor,
  facebookDescriptor,
  threadsDescriptor,
];

export function providerDescriptorFor(provider: string): ProviderDescriptor | undefined {
  const normalized = provider.toLowerCase();
  return PROVIDER_DESCRIPTORS.find((descriptor) => descriptor.providers.includes(normalized));
}

interface PlatformSettingsProps {
  provider: string;
  channelName: string;
  channelId: string;
  capability?: PlatformCapability;
  settings: ProviderSettings;
  mediaKinds: readonly ("image" | "video")[];
  onChange: (newSettings: ProviderSettings) => void;
  onRequirementsChange?: (
    channelId: string,
    requirements: TikTokPublishingRequirements | null,
  ) => void;
}

export function settingsForAttachmentOrder(
  settings: ProviderSettings,
  assetIds: readonly string[],
) {
  const content = settings.content;
  if (
    !Array.isArray(settings.media_options) &&
    assetIds.length === 1 &&
    content !== null &&
    typeof content === "object" &&
    !Array.isArray(content)
  ) {
    const entries = Object.entries(content);
    const perItem = entries.filter(([key]) => key === "alt_text" || key === "user_tags");
    if (perItem.length)
      settings = {
        ...settings,
        content: Object.fromEntries(
          entries.filter(([key]) => key !== "alt_text" && key !== "user_tags"),
        ),
        media_options: [Object.fromEntries(perItem)],
      };
  }
  if (!Array.isArray(settings.media_options)) return settings;
  const metadata: readonly unknown[] = settings.media_options;
  const previous = settings._instagram_media_asset_ids;
  if (!Array.isArray(previous) || !previous.every((id) => typeof id === "string")) {
    return { ...settings, _instagram_media_asset_ids: [...assetIds] };
  }
  if (previous.length === assetIds.length && previous.every((id, index) => id === assetIds[index]))
    return settings;
  return {
    ...settings,
    _instagram_media_asset_ids: [...assetIds],
    media_options: assetIds.map((id) => metadata[previous.indexOf(id)] ?? {}),
  };
}
export function PlatformSettings({
  provider,
  channelName,
  channelId,
  capability,
  mediaKinds,
  settings,
  onChange,
  onRequirementsChange,
}: PlatformSettingsProps) {
  const descriptor = providerDescriptorFor(provider);
  const usesRequirements = descriptor?.usesRequirements === true && settings.post_mode !== "inbox";
  const scope = useSessionScope();
  const { t } = useI18n();
  const requirementsQuery = usePlatformPublishingRequirements(scope, channelId, usesRequirements);
  const requirements =
    requirementsQuery.isFetchedAfterMount &&
    !requirementsQuery.isError &&
    requirementsQuery.data &&
    requirementsQuery.data.platform === "tiktok"
      ? requirementsQuery.data
      : null;

  useEffect(() => {
    onRequirementsChange?.(channelId, usesRequirements ? requirements : null);
  }, [channelId, usesRequirements, requirements, onRequirementsChange]);

  const validation =
    descriptor?.validate?.({
      channelName,
      settings,
      capability,
      requirements,
      mediaKinds,
      t,
    }) ?? [];
  if (!descriptor) return null;

  const update = (key: string, value: ProviderSettings[string]) => {
    onChange({
      ...settings,
      [key]: value,
    });
  };

  const updateMany = (patch: ProviderSettings) => {
    onChange({ ...settings, ...patch });
  };

  const Editor = descriptor.Editor;
  return (
    <>
      <Editor
        channelName={channelName}
        settings={settings}
        update={update}
        updateMany={updateMany}
        requirements={requirements}
        mediaKinds={mediaKinds}
        t={t}
      />
      {usesRequirements && !requirements && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={requirementsQuery.isFetching}
          onClick={() => void requirementsQuery.refetch()}
        >
          {t("Load TikTok creator information")}
        </Button>
      )}
      {validation.length > 0 && (
        <ul className="list-disc pl-4 text-xs text-ink-3">
          {validation.map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      )}
    </>
  );
}
