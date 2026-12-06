import { describe, expect, it } from "vite-plus/test";

import { oauthOutcomeMessage, platformDisplayName } from "./platforms";

describe("platformDisplayName", () => {
  it.each([
    ["tiktok", "TikTok"],
    ["youtube", "YouTube"],
    ["instagram", "Instagram"],
    ["facebook", "Facebook"],
    ["threads", "Threads"],
    ["unknown", "unknown"],
    ["constructor", "constructor"],
    ["__proto__", "__proto__"],
    ["toString", "toString"],
  ])("the platform %s", (platform, name) => {
    expect(platformDisplayName(platform)).toEqual(name);
  });
});

describe("oauthOutcomeMessage", () => {
  it.each([
    ["connected", "YouTube connected successfully."],
    [
      "connection_failed",
      "YouTube authorization succeeded, but the account could not be saved. Try connecting again.",
    ],
    ["consent_denied", "YouTube connection was cancelled before permission was granted."],
    [
      "missing_code",
      "YouTube connection could not be completed because the provider omitted its code.",
    ],
    [
      "provider_error",
      "YouTube connection could not be completed because the provider rejected the exchange.",
    ],
    ["provider_unavailable", "YouTube connection is not available yet."],
    [
      "selection_required",
      "YouTube authorization did not identify a single publishing account. Choose the intended account in the provider and try again.",
    ],
    [
      "state_invalid",
      "YouTube connection expired or could not be verified. Start again when the provider is available.",
    ],
  ])("the %s outcome", (outcome, message) => {
    expect(oauthOutcomeMessage(outcome, "youtube")).toEqual(message);
  });

  it.each([
    ["no outcome", null, "youtube"],
    ["no provider", "connected", null],
    ["an unknown outcome", "unknown", "youtube"],
    ["a constructor outcome", "constructor", "facebook"],
    ["a toString outcome", "toString", "facebook"],
    ["a prototype outcome", "__proto__", "facebook"],
  ])("%s", (_example, outcome, provider) => {
    expect(oauthOutcomeMessage(outcome, provider)).toEqual(null);
  });
});
