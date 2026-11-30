import type { LogLevel } from "effect";

import type { LogFields, RetryClass } from "./log";

const levels: Readonly<Record<LogLevel.LogLevel, "debug" | "error" | "info" | "warn">> = {
  All: "info",
  Debug: "debug",
  Error: "error",
  Fatal: "error",
  Info: "info",
  None: "info",
  Trace: "debug",
  Warn: "warn",
};

const retryClasses = new Set<string>([
  "client_retry",
  "none",
  "platform_retry",
  "provider_backoff",
  "queue_backoff",
  "reconciliation",
  "workflow_backoff",
]);

function isThrown(item: object): boolean {
  return item instanceof Error || "_tag" in item;
}

function isRetryClass(value: unknown): value is RetryClass {
  return typeof value === "string" && retryClasses.has(value);
}

function isOutcome(value: unknown): value is number | string {
  return typeof value === "number" || typeof value === "string";
}

export function effectLogEntry(
  message: unknown,
  annotations: Readonly<Record<string, unknown>>,
  logLevel: LogLevel.LogLevel,
) {
  const extraFields = { ...annotations };
  let event: string | undefined;
  const items: unknown[] = Array.isArray(message) ? message : [message];
  for (const item of items) {
    if (typeof item === "string") {
      event ??= item;
    } else if (item !== null && typeof item === "object") {
      Object.assign(extraFields, item);
      if (isThrown(item)) {
        extraFields.error = item;
        if ("code" in item && typeof item.code === "string") extraFields.error_code = item.code;
      }
    }
  }
  const level = levels[logLevel];
  const outcome = extraFields.outcome;
  const retryClass = extraFields.retry_class;
  const fields: LogFields = {
    event: event ?? "effect_log",
    ...extraFields,
    outcome: isOutcome(outcome) ? outcome : level === "error" ? "failure" : "success",
    retry_class: isRetryClass(retryClass) ? retryClass : "none",
  };
  return { level, fields };
}
