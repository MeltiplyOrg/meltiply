import { z } from "zod";

export const PostProviderOptions = z
  .record(z.string(), z.unknown())
  .meta({ id: "PostProviderOptions" });

export const ProviderPublishOptions = z
  .record(z.string(), z.unknown())
  .meta({ id: "ProviderPublishOptions" });

export const providerOptionSchemas = ["PostProviderOptions", "ProviderPublishOptions"];
