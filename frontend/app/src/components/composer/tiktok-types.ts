import type { TikTokSettings } from "@/api/types";
import type { ProviderEditorProps } from "./provider-descriptor";

export interface TikTokComposerSettings extends TikTokSettings {
  post_mode?: "direct" | "inbox";
  auto_add_music?: boolean;
  brand_content?: boolean;
  brand_organic?: boolean;
  is_ai_generated?: boolean;
  disclose?: boolean;
}
type EditorProps = ProviderEditorProps<TikTokComposerSettings>;
export type TikTokFieldProps = Pick<EditorProps, "settings" | "update" | "t"> & { fieldId: string };

export function disclosesContent(tt: Partial<TikTokComposerSettings>): boolean {
  return tt.disclose ?? Boolean(tt.brand_content || tt.brand_organic);
}
