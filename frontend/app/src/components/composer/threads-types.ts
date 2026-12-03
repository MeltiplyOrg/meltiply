import type { PostTargetInput } from "@/types";
import type { ProviderEditorProps } from "./provider-descriptor";

export type ThreadsComposerSettings = NonNullable<
  NonNullable<PostTargetInput["provider_options"]>["threads"]
>;

export type ThreadsFieldProps = Pick<
  ProviderEditorProps<ThreadsComposerSettings>,
  "settings" | "update" | "t"
>;
