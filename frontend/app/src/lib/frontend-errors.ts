import { translate, type Language } from "@/lib/i18n";

const publicMessages = new Map([
  ["active_organization_required", "Choose an active workspace to continue."],
  ["asset_in_use", "This asset cannot be deleted while it is in use."],
  ["conflict", "This changed while you were working. Refresh and try again."],
  [
    "connected_account_limit_reached",
    "This workspace has reached its connected account limit. Disconnect an account before connecting another.",
  ],
  ["daily_publish_limit_reached", "Daily publish limit reached. Try again tomorrow."],
  ["publishing_frozen", "Publishing is frozen for this workspace."],
  ["quota_exceeded", "Your storage or upload quota has been reached."],
  ["rate_limited", "Too many requests. Wait a moment and try again."],
  [
    "storage_limit_reached",
    "This upload would exceed the workspace storage limit. Remove media or upgrade your plan.",
  ],
  ["workspace_suspended", "This workspace is suspended."],
]);

const genericErrorMessage = "An error has occurred.";
const genericErrorCodes = new Set(["dependency_unavailable", "provider_unavailable"]);

function hasNumericStatus(error: unknown): error is { status: number } {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof error.status === "number"
  );
}

function hasStringCode(error: unknown): error is { code: string } {
  return (
    typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
  );
}

function errorStatus(error: unknown): number | undefined {
  return hasNumericStatus(error) ? error.status : undefined;
}

export function apiErrorCode(error: unknown): string | undefined {
  return hasStringCode(error) ? error.code : undefined;
}

type ErrorDetailLike = { actual?: number; code: string; limit?: number };

function hasDetails(error: object): error is { details: readonly ErrorDetailLike[] } {
  return "details" in error && Array.isArray(error.details);
}

function limitDetail(
  details: readonly ErrorDetailLike[],
  code: string,
): ErrorDetailLike | undefined {
  return details.find((entry) => entry?.code === code && entry?.limit !== undefined);
}

function limitMessage(
  detail: ErrorDetailLike,
  code: string,
  language: Language,
): string | undefined {
  if (detail.limit === undefined) return undefined;
  const format = (value: number) => new Intl.NumberFormat(language).format(value);
  if (code === "daily_publish_limit_reached") {
    return translate(
      language,
      "Daily publish limit reached. This workspace can publish at most {limit} times per day on the current plan. Try again tomorrow.",
      { limit: format(detail.limit) },
    );
  }
  if (code === "connected_account_limit_reached" && detail.actual !== undefined) {
    return translate(
      language,
      "Connected account limit reached ({actual}/{limit}). Disconnect an account before connecting another.",
      { actual: format(detail.actual), limit: format(detail.limit) },
    );
  }
  if (code === "storage_limit_reached" && detail.actual !== undefined) {
    return translate(
      language,
      "Storage limit reached ({actual}/{limit} bytes). Remove media or upgrade your plan.",
      { actual: format(detail.actual), limit: format(detail.limit) },
    );
  }
  return undefined;
}

export function userFacingErrorMessage(error: unknown, language: Language = "en"): string {
  const status = errorStatus(error);
  if (status !== undefined && status >= 500) {
    return translate(language, genericErrorMessage);
  }

  const code = apiErrorCode(error);
  if (code && genericErrorCodes.has(code)) {
    return translate(language, genericErrorMessage);
  }
  if (code !== undefined && hasStringCode(error)) {
    const details = hasDetails(error) ? error.details : [];
    const detail = limitDetail(details, code);
    const limit = detail === undefined ? undefined : limitMessage(detail, code, language);
    if (limit !== undefined) return limit;
  }
  const publicMessage = code === undefined ? undefined : publicMessages.get(code);
  if (publicMessage !== undefined) {
    return translate(language, publicMessage);
  }

  if (status === 401 || status === 403) {
    return translate(language, "Your session no longer has access to this workspace.");
  }
  if (status === 404) return translate(language, "That item is no longer available.");
  return translate(language, genericErrorMessage);
}
