import { Layer } from "effect";
import {
  cachedProviderRegistryFromEnvironment,
  createProviderServiceLive,
  type ProviderRegistry,
} from "@meltiply/providers";

import { automationReportingLayer } from "../src/effect/scope";
import { queuePublisherLive } from "../src/effect/services";
import type { AutomationEnv, MediaProcessorStub } from "../src/env";

export function integrationJobLayer(env: AutomationEnv, registry?: ProviderRegistry) {
  return Layer.mergeAll(
    createProviderServiceLive({
      get: (platform) => (registry ?? cachedProviderRegistryFromEnvironment(env)).get(platform),
    }),
    queuePublisherLive,
    automationReportingLayer(env).layer,
  );
}

export function fakeSendEmail(
  send: (message: EmailMessage | EmailMessageBuilder) => Promise<unknown>,
): SendEmail {
  const handler = async (message: EmailMessage | EmailMessageBuilder): Promise<EmailSendResult> => {
    const result = await send(message);
    if (
      result !== null &&
      typeof result === "object" &&
      "messageId" in result &&
      typeof result.messageId === "string"
    ) {
      return { messageId: result.messageId };
    }
    return { messageId: "test-email-message-id" };
  };
  return { send: handler };
}

export function fakeMediaProcessor(
  process: MediaProcessorStub["process"],
): NonNullable<AutomationEnv["MEDIA_PROCESSOR"]> {
  return {
    get: () => ({ process }),
    idFromName: (name) => ({
      equals: (other) => other.toString() === name,
      name,
      toString: () => name,
    }),
  };
}
