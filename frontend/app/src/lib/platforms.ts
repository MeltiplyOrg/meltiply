import { isPlatform, type Platform } from "@meltiply/domain";
import { reportUnknownContractValue } from "./frontend-telemetry";
import { translate, type Language } from "./i18n";
import type { ConnectionStatus } from "@/types";

const CONNECTION_STATUS_ROSTER = {
  connected: true,
  expiring: true,
  expired: true,
  revoked: true,
  reconnect_required: true,
} satisfies Record<ConnectionStatus, true>;

export const CONNECTION_STATUSES = Object.keys(CONNECTION_STATUS_ROSTER).filter(
  (key): key is ConnectionStatus => Object.hasOwn(CONNECTION_STATUS_ROSTER, key),
);

const oauthOutcomes = new Map([
  ["connected", "{platform} connected successfully."],
  [
    "connection_failed",
    "{platform} authorization succeeded, but the account could not be saved. Try connecting again.",
  ],
  ["consent_denied", "{platform} connection was cancelled before permission was granted."],
  [
    "missing_code",
    "{platform} connection could not be completed because the provider omitted its code.",
  ],
  [
    "provider_error",
    "{platform} connection could not be completed because the provider rejected the exchange.",
  ],
  ["provider_unavailable", "{platform} connection is not available yet."],
  [
    "selection_required",
    "{platform} authorization did not identify a single publishing account. Choose the intended account in the provider and try again.",
  ],
  [
    "state_invalid",
    "{platform} connection expired or could not be verified. Start again when the provider is available.",
  ],
]);

const displayNames = {
  tiktok: "TikTok",
  youtube: "YouTube",
  instagram: "Instagram",
  facebook: "Facebook",
  threads: "Threads",
} satisfies Record<Platform, string>;

export function platformDisplayName(platform: string): string {
  if (isPlatform(platform)) {
    return displayNames[platform];
  }
  reportUnknownContractValue("platform", platform);
  return platform;
}

export function oauthOutcomeMessage(
  outcome: string | null,
  provider: string | null,
  language: Language = "en",
): string | null {
  if (!outcome || !provider) return null;
  const message = oauthOutcomes.get(outcome);
  if (message === undefined) {
    reportUnknownContractValue("oauth_outcome", outcome);
    return null;
  }
  return translate(language, message, { platform: platformDisplayName(provider) });
}
