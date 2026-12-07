import { describe, expect, it } from "vite-plus/test";
import { channelDrafts, postTargets, sharedCaptionLimit } from "./channel-drafts";
import { attachmentEntry, capability, channel } from "./composer-test-fixtures";

const sources = {
  channels: [
    channel("one", "instagram", "First"),
    channel("two", "instagram", "Second"),
    channel("three", "facebook", "Page"),
  ],
  overrides: {
    two: { content: "Own text", hasOverride: true, settings: {}, signature: null },
  },
  sharedContent: "Shared",
  signatureTemplate: "Footer",
  profileNames: new Map([["profile-a", "Alpha"]]),
  attachments: [attachmentEntry("a"), attachmentEntry("b")],
  attachmentOverrides: { two: ["b"] },
  capabilityByPlatform: new Map([
    ["instagram", capability("instagram", { max_caption_length: 2_200 })],
    ["facebook", capability("facebook", { max_caption_length: 500 })],
  ]),
};

describe("Channel drafts", () => {
  const drafts = channelDrafts(sources);

  it("resolves each Channel's text, signature, attachments, and label", () => {
    expect(
      drafts.map((draft) => [
        draft.label,
        draft.content,
        draft.signature,
        draft.attachments.map((attachment) => attachment.assetId),
      ]),
    ).toEqual([
      ["Instagram · First", "Shared", "Footer", ["a", "b"]],
      ["Instagram · Second", "Own text", null, ["b"]],
      ["Facebook", "Shared", "Footer", ["a", "b"]],
    ]);
  });

  it("bounds shared text by the tightest known caption limit", () => {
    expect(sharedCaptionLimit(drafts)).toBe(500);
    expect(sharedCaptionLimit([])).toBeNull();
  });

  it("builds targets that override only what the Channel changed", () => {
    const targets = postTargets(drafts, sources.attachmentOverrides, {}, "draft");
    expect(targets[0].description_override).toBeNull();
    expect(targets[0].attachment_ids).toBeUndefined();
    expect(targets[1]).toMatchObject({
      platform_account_id: "two",
      description_override: "Own text",
      signature: null,
      attachment_ids: ["b"],
    });
  });
});
