import { Option, Schema } from "effect";

export const authRefreshRequestEvent = "meltiply:auth-refresh-request";
export const authSessionRefreshedEvent = "meltiply:auth-session-refreshed";
export const runtimeStatusEvent = "meltiply:runtime-status";

const RuntimeStatusDetailSchema = Schema.Struct({
  kind: Schema.Literals([
    "active-organization",
    "auth-expired",
    "maintenance",
    "offline",
    "recoverable",
  ]),
  message: Schema.String,
  requestId: Schema.optional(Schema.NullOr(Schema.String)),
});

export type RuntimeStatusDetail = typeof RuntimeStatusDetailSchema.Type;

const decodeRuntimeStatusDetail = Schema.decodeUnknownOption(RuntimeStatusDetailSchema);

export function runtimeStatusDetailFrom(event: Event): RuntimeStatusDetail | null {
  return event instanceof CustomEvent
    ? Option.getOrNull(decodeRuntimeStatusDetail(event.detail))
    : null;
}

export function dispatchRuntimeStatus(detail: RuntimeStatusDetail | null) {
  window.dispatchEvent(new CustomEvent(runtimeStatusEvent, { detail }));
}
