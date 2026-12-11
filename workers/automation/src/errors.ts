import { errorMessage } from "@meltiply/domain";
import { Data } from "effect";

export class AutomationError extends Data.TaggedError("AutomationError")<{
  readonly cause?: unknown;
  readonly message: string;
}> {}

export function automationError(message: string): (cause: unknown) => AutomationError {
  return (cause) => new AutomationError({ cause, message: errorMessage(cause, message) });
}

export function toAutomationError(cause: unknown): AutomationError {
  return cause instanceof AutomationError
    ? cause
    : new AutomationError({ cause, message: errorMessage(cause, "unknown error") });
}

const urlPattern = /https?:\/\/\S+/gi;
const credentialPattern = /(token|secret|password)=\S+/gi;

export function toError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause));
}

export function safeErrorMessage(cause: unknown, fallback = "unknown job error"): string {
  return errorMessage(cause, fallback)
    .replace(urlPattern, "[REDACTED_URL]")
    .replace(credentialPattern, "$1=[REDACTED]")
    .slice(0, 1_000);
}
