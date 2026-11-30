import { translate, type Language } from "@/lib/i18n";

const publicMessages = new Map([
  ["active_organization_required", "Choose an active workspace to continue."],
  ["asset_in_use", "This asset cannot be deleted while it is in use."],
  ["conflict", "This changed while you were working. Refresh and try again."],
  ["quota_exceeded", "Your storage or upload quota has been reached."],
  ["rate_limited", "Too many requests. Wait a moment and try again."],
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

export function userFacingErrorMessage(error: unknown, language: Language = "en"): string {
  const status = errorStatus(error);
  if (status !== undefined && status >= 500) {
    return translate(language, genericErrorMessage);
  }

  const code = apiErrorCode(error);
  if (code && genericErrorCodes.has(code)) {
    return translate(language, genericErrorMessage);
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
