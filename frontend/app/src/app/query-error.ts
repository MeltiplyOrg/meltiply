type UnknownError = unknown;

import { ApiError } from "@/lib/api";
import { userFacingErrorMessage } from "@/lib/frontend-errors";
import { reportFrontendError } from "@/lib/frontend-telemetry";
import {
  authRefreshRequestEvent,
  dispatchRuntimeStatus,
  type RuntimeStatusDetail,
} from "@/lib/runtime-events";

export function transportStatus(error: UnknownError, isOnline: boolean): RuntimeStatusDetail {
  if (!(error instanceof TypeError)) {
    return {
      kind: "recoverable",
      message: "We could not refresh this view. Try again in a moment.",
    };
  }
  return isOnline
    ? {
        kind: "recoverable",
        message: "Meltiply could not reach the API. Check your connection and try again.",
      }
    : { kind: "offline", message: "Changes are paused until your connection returns." };
}

export function reportQueryError(error: UnknownError): void {
  if (!(error instanceof ApiError)) {
    reportFrontendError(error, "query-cache");
    dispatchRuntimeStatus(transportStatus(error, navigator.onLine));
    return;
  }

  if (error.status === 401) {
    window.dispatchEvent(new CustomEvent(authRefreshRequestEvent, { detail: error }));
    return;
  }
  if (error.code === "active_organization_required") {
    dispatchRuntimeStatus({
      kind: "active-organization",
      message: userFacingErrorMessage(error),
    });
    return;
  }
  if (error.status === 503) {
    dispatchRuntimeStatus({
      kind: "maintenance",
      message: userFacingErrorMessage(error),
    });
    return;
  }
  if (error.retryable) {
    dispatchRuntimeStatus({
      kind: "recoverable",
      message: userFacingErrorMessage(error),
    });
  }
}
