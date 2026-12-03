// @vitest-environment jsdom

import { writeCookieConsent } from "@meltiply/ui/cookie-consent";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  clearRecovery,
  readRecovery,
  recoveredAttachmentOverrides,
  recoveredProfileCopies,
  recoveryRecord,
  writeRecovery,
  type RecoverableComposition,
} from "./composer-recovery";
import { attachmentEntry } from "./composer-test-fixtures";

const composition: RecoverableComposition = {
  attachmentOverrides: { channel: ["a"] },
  attachments: [attachmentEntry("a"), attachmentEntry(null)],
  channelOverrides: {},
  removedAssetIds: new Set(["old"]),
  scheduleDate: "2027-01-01T09:00",
  sharedContent: "Interrupted",
  profileIds: ["profile-a"],
  selectedChannelIds: ["channel"],
  profileCopies: new Map([["profile-b", { postId: "copy", assets: new Map([["a", "b"]]) }]]),
};

afterEach(() => {
  window.localStorage.clear();
  document.cookie = "meltiply-consent=; Path=/; Max-Age=0";
});

describe("composer recovery", () => {
  it("round-trips an interrupted composition without unstarted uploads", () => {
    writeCookieConsent({ functional: true });
    writeRecovery("scope", recoveryRecord(composition, null));
    const record = readRecovery("scope");
    expect(record?.attachments.map((attachment) => attachment.assetId)).toEqual(["a"]);
    expect(record?.removedAssetIds).toEqual(["old"]);
    expect(record && recoveredAttachmentOverrides(record)).toEqual({ channel: ["a"] });
    expect(record && recoveredProfileCopies(record).get("profile-b")?.assets.get("a")).toBe("b");
    clearRecovery("scope");
    expect(readRecovery("scope")).toBeNull();
  });

  it("keeps nothing for an empty new composition, but keeps a saved Post emptied by edits", () => {
    const empty = { ...composition, attachments: [], sharedContent: "" };
    expect(recoveryRecord(empty, null)).toBeNull();
    expect(recoveryRecord(empty, "post")).not.toBeNull();
  });

  it("discards a record it cannot decode", () => {
    writeCookieConsent({ functional: true });
    window.localStorage.setItem("meltiply.composer.v2.scope", "{");
    expect(readRecovery("scope")).toBeNull();
  });
});
