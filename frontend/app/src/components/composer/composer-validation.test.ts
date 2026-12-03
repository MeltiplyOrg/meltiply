import { describe, expect, it } from "vite-plus/test";
import type { ChannelDraft } from "./channel-drafts";
import { attachmentEntry, capability, draft, translate } from "./composer-test-fixtures";
import { validateSubmission, type SubmissionInput } from "./composer-validation";

function submission(changes: Partial<SubmissionInput> = {}): SubmissionInput {
  return {
    type: "now",
    drafts: [draft("facebook")],
    attachments: [],
    selectedProfileIds: ["profile-a"],
    ownerProfileId: "profile-a",
    profileNames: new Map([["profile-a", "Alpha"]]),
    sharedContent: "Caption",
    scheduleIsValid: true,
    queueIsValid: true,
    capabilitiesPending: false,
    providerErrors: [],
    t: translate,
    ...changes,
  };
}

describe("composer validation", () => {
  it("accepts a complete publication", () => {
    expect(validateSubmission(submission())).toEqual([]);
  });

  it("needs only a Brand Profile and some content for a draft", () => {
    expect(
      validateSubmission(
        submission({
          type: "draft",
          drafts: [],
          ownerProfileId: null,
          sharedContent: " ",
          capabilitiesPending: true,
        }),
      ),
    ).toEqual([
      "Select a Brand Profile before publishing.",
      "Post must contain text content or at least one media item.",
    ]);
  });

  it("lists destination, composition, limit, and provider errors in that order", () => {
    expect(
      validateSubmission(
        submission({
          type: "schedule",
          drafts: [],
          scheduleIsValid: false,
          capabilitiesPending: true,
          providerErrors: ["Provider choice missing."],
        }),
      ),
    ).toEqual([
      "Please select at least one destination channel.",
      "Alpha: select at least one destination channel.",
      "Please provide a valid schedule date and time.",
      "Platform publishing limits are still loading; try again in a moment.",
      "Provider choice missing.",
    ]);
  });

  it("applies caption and media limits to each Channel", () => {
    const limited = draft("facebook", {
      content: "Too long",
      attachments: [attachmentEntry("a"), attachmentEntry("b", { assetStatus: "processing" })],
      capability: capability("facebook", { max_caption_length: 3, max_media_count: 1 }),
    });
    expect(validateSubmission(submission({ drafts: [limited] }))).toEqual([
      "facebook: text exceeds the 3-character limit for this platform.",
      "facebook: accepts at most 1 attachment(s) per post.",
      "facebook: cannot publish more than one attachment per post.",
      "facebook: wait for attachment b.png to finish processing before publishing.",
    ]);
  });
});

describe("per-Platform content rules", () => {
  const errorsFor = (...args: Parameters<typeof draft>) =>
    validateSubmission(submission({ drafts: [draft(...args)], sharedContent: "" }));

  it("rejects a caption or signature on a Story", () => {
    expect(errorsFor("instagram", { settings: { post_type: "story" } })).toEqual([
      "instagram: Stories do not accept a caption or signature. Clear this Channel's custom text and turn off its signature.",
    ]);
  });

  it.each<[Parameters<typeof draft>[0], ChannelDraft["settings"]]>([
    ["facebook", { link: "https://example.com" }],
    ["facebook", { post_type: "live" }],
    ["youtube", { post_type: "live" }],
    ["threads", { repost_id: "123" }],
    ["threads", { gif_attachment: { provider: "GIPHY", gif_id: "gif" } }],
    ["threads", { text_attachment: { plaintext: "Long text" } }],
  ])("lets %s publish hosted content without text or media", (provider, settings) => {
    expect(
      errorsFor(provider, {
        content: "",
        settings,
        capability: capability("youtube", { min_media_count: provider === "youtube" ? 1 : 0 }),
      }),
    ).toEqual([]);
  });

  it("holds a TikTok video caption to the direct-post limit", () => {
    const video = {
      content: "x".repeat(2_201),
      attachments: [attachmentEntry("clip", { assetType: "video" })],
    };
    expect(errorsFor("tiktok", video)).toEqual([
      "tiktok: text exceeds the 2200-character limit for this platform.",
    ]);
    expect(errorsFor("tiktok", { ...video, settings: { post_mode: "inbox" } })).toEqual([]);
  });
});
