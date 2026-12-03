import type React from "react";
import { Schema } from "effect";
import { Card } from "@meltiply/ui/card";
import type { TranslationValues } from "@/lib/i18n";
import type { PlatformCapability, PostTargetInput, TikTokPublishingRequirements } from "@/types";

export const providerSettingsSchema = Schema.Record(Schema.String, Schema.Unknown);
export type ProviderSettings = typeof providerSettingsSchema.Type;

export type Translate = (message: string, values?: TranslationValues) => string;
export type MediaKinds = readonly ("image" | "video")[];

export interface ProviderEditorProps<S> {
  channelName: string;
  settings: Partial<S>;
  update: (key: string, value: ProviderSettings[string]) => void;
  updateMany: (patch: ProviderSettings) => void;
  requirements: TikTokPublishingRequirements | null;
  mediaKinds: MediaKinds;
  t: Translate;
}

export interface ProviderValidationContext<S> {
  channelName: string;
  settings: Partial<S>;
  capability: PlatformCapability | undefined;
  requirements: TikTokPublishingRequirements | null;
  mediaKinds: MediaKinds;
  t: Translate;
}

interface ContentRuleContext {
  platform: string;
  mediaKinds: MediaKinds;
}

export interface ContentRules {
  hostsContent?: boolean;
  captionless?: boolean;
  captionLimit?: number;
  mediaOptional?: boolean;
}

export interface ProviderSpec<S> {
  providers: readonly string[];
  usesRequirements?: boolean;
  read: (settings: ProviderSettings) => Partial<S>;
  Editor: React.ComponentType<ProviderEditorProps<S>>;
  applyTarget?: (
    target: PostTargetInput,
    settings: Partial<S>,
    mediaKinds: MediaKinds,
    requirements: TikTokPublishingRequirements | null,
    purpose: "draft" | "publication",
  ) => void;
  readTarget?: (target: PostTargetInput) => Partial<S>;
  validate?: (context: ProviderValidationContext<S>) => string[];
  contentRules?: (settings: Partial<S>, context: ContentRuleContext) => ContentRules;
}

export type ProviderDescriptor = ProviderSpec<ProviderSettings>;

export function defineProviderDescriptor<S>(spec: ProviderSpec<S>): ProviderDescriptor {
  const { Editor, applyTarget, contentRules, read, readTarget, validate } = spec;
  const ErasedEditor = (props: ProviderEditorProps<ProviderSettings>) => (
    <Editor
      channelName={props.channelName}
      settings={read(props.settings)}
      update={props.update}
      updateMany={props.updateMany}
      requirements={props.requirements}
      t={props.t}
      mediaKinds={props.mediaKinds}
    />
  );
  return {
    providers: spec.providers,
    usesRequirements: spec.usesRequirements,
    read: (settings) => settings,
    Editor: ErasedEditor,
    applyTarget: applyTarget
      ? (target, settings, mediaKinds, requirements, purpose) =>
          applyTarget(target, read(settings), mediaKinds, requirements, purpose)
      : undefined,
    readTarget: readTarget ? (target) => ({ ...readTarget(target) }) : undefined,
    validate: validate
      ? (context) => validate({ ...context, settings: read(context.settings) })
      : undefined,
    contentRules: contentRules
      ? (settings, context) => contentRules(read(settings), context)
      : undefined,
  };
}

export function ProviderPanel({
  channelName,
  t,
  children,
}: {
  channelName: string;
  t: Translate;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <Card className="@container flex flex-col gap-4 rounded-control p-4 shadow-none">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-ink flex items-center gap-2">
          {t("{name} Configuration", { name: channelName })}
        </span>
      </div>
      {children}
    </Card>
  );
}
