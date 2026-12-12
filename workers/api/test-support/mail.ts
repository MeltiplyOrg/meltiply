import { Effect, Layer } from "effect";

import { MailService, type MailServiceShape } from "../src/mail";

export function createMailServiceTest(
  impl?: Partial<MailServiceShape>,
): Layer.Layer<MailService, never, never> {
  const service: MailServiceShape = {
    send: impl?.send ?? (() => Effect.succeed({ submissionId: "test-submission-id" })),
  };
  return Layer.succeed(MailService, service);
}
