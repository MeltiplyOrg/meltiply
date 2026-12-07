// @vitest-environment jsdom

import { describe, expect, it } from "vite-plus/test";
import type { Post } from "@/types";
import { submitSinglePost, type SubmitEffects, type SubmitRequest } from "./composer-submit";
import { attachmentEntry, translate } from "./composer-test-fixtures";

const saved: Post = {
  analytics: null,
  distribution_analytics: [],
  queue_membership: null,
  id: "post",
  org_id: "org",
  brand_profile_id: "profile-a",
  title: "",
  default_text: "Caption",
  status: "draft",
  revision: 1,
  attachments: [],
  targets: [],
  distributions: [],
  created_at: "2027-01-01T00:00:00.000Z",
  updated_at: "2027-01-01T00:00:00.000Z",
};

function recorder() {
  const steps: string[] = [];
  const unexpected = () => Promise.reject(new Error("unexpected mutation"));
  const effects: SubmitEffects = {
    t: translate,
    copiesRef: { current: new Map() },
    batchAbortRef: { current: null },
    create: () => {
      steps.push("create");
      return Promise.resolve(saved);
    },
    update: unexpected,
    schedule: ({ input }) => {
      steps.push(`schedule ${input.queue_id ?? input.scheduled_at}`);
      return Promise.resolve(saved);
    },
    setProgress: () => steps.push("progress"),
    setErrorMessage: () => steps.push("error"),
    isStale: () => false,
    markDirty: () => steps.push("dirty"),
    clearRecovery: () => steps.push("clear recovery"),
    markClean: () => steps.push("clean"),
    adoptSavedPost: (post) => steps.push(`adopt ${post.id}`),
    releaseComposition: () => steps.push("release"),
    refreshWorkspace: () => {
      steps.push("refresh");
      return Promise.resolve();
    },
    onPostSuccess: () => steps.push("success"),
  };
  return { steps, effects };
}

const request: SubmitRequest = {
  type: "draft",
  brandProfileId: "profile-a",
  selectedProfileIds: ["profile-a"],
  profileIdByChannelId: new Map(),
  attachments: [attachmentEntry("a")],
  files: new Map(),
  sharedContent: "Caption",
  postId: null,
  workspaceId: null,
  queueId: "queue",
  scheduledAt: () => "2027-01-02T09:00:00.000Z",
  buildTargets: () => [],
};

describe("single Post submission", () => {
  it("keeps the composition open after saving a draft", async () => {
    const { steps, effects } = recorder();
    await expect(submitSinglePost(request, effects)).resolves.toBe(true);
    expect(steps).toEqual(["create", "adopt post", "clear recovery", "refresh"]);
  });

  it.each([
    ["schedule", "2027-01-02T09:00:00.000Z"],
    ["queue", "queue"],
    ["now", "null"],
  ] as const)("releases the composition after a %s submission", async (type, when) => {
    const { steps, effects } = recorder();
    await submitSinglePost({ ...request, type }, effects);
    expect(steps).toEqual([
      "create",
      "adopt post",
      `schedule ${when}`,
      "clear recovery",
      "release",
      "refresh",
      "success",
    ]);
  });
});
