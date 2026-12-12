import type { Post } from "@meltiply/domain";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { setupServer } from "msw/node";
import { createPreviewHandlers } from "./handlers";

const origin = "http://localhost:3000";
vi.stubGlobal("location", new URL(origin));
const server = setupServer(...createPreviewHandlers());
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers(...createPreviewHandlers()));
afterAll(() => {
  server.close();
  vi.unstubAllGlobals();
});
const postPath = `${origin}/api/v1/posts/49000000-0000-4000-8000-000000000001`;
const profileId = "c0000000-0000-4000-8000-000000000001";

async function readAllPosts(): Promise<Post[]> {
  const posts: Post[] = [];
  for (let offset = 0; offset < 10_000; offset += 60) {
    const page: { posts: Post[]; has_more: boolean } = await fetch(
      `${origin}/api/v1/posts?limit=60&offset=${offset}`,
    ).then((response) => response.json());
    posts.push(...page.posts);
    if (!page.has_more) return posts;
  }
  throw new Error("Preview pagination never reached the end of the seeded Posts");
}

describe("contract-driven UI preview HTTP boundary", () => {
  it("retains the database seed's ordered composition separately from its frozen publication", async () => {
    const response = await fetch(`${origin}/api/v1/posts/49000000-0000-4000-8000-000000000001`);
    expect(response.status).toBe(200);
    const post: Post = await response.json();
    expect(post.attachments.map((attachment) => attachment.asset_id)).toEqual([
      "d7000000-0000-4000-8000-000000000001",
      "d7000000-0000-4000-8000-000000000002",
      "d7000000-0000-4000-8000-000000000003",
    ]);
    const published = post.distributions.find(
      (distribution) => distribution.id === "f8000000-0000-4000-8000-000000000101",
    );
    expect(published?.publication?.media.map((media) => media.asset_id)).toEqual([
      "d7000000-0000-4000-8000-000000000001",
      "d7000000-0000-4000-8000-000000000002",
    ]);
  });

  it("keeps one Channel's analytics history separate from other Distributions", async () => {
    const distributionId = "f8000000-0000-4000-8000-000000000101";
    const response = await fetch(`${origin}/api/v1/analytics/${distributionId}`);
    expect(response.status).toBe(200);
    const body: { snapshots: { distribution_id: string; views: number }[] } = await response.json();
    expect(body.snapshots.some((snapshot) => snapshot.views > 0)).toBe(true);
    expect(new Set(body.snapshots.map((snapshot) => snapshot.distribution_id))).toEqual(
      new Set([distributionId]),
    );
  });

  it("returns empty collections without removing the authenticated workspace shell", async () => {
    server.resetHandlers(...createPreviewHandlers({ scenario: "empty" }));
    const session = await fetch(`${origin}/api/auth/get-session`).then((response) =>
      response.json(),
    );
    const posts = await fetch(`${origin}/api/v1/posts`).then((response) => response.json());
    expect(posts.posts).toEqual([]);
    const profile = await fetch(`${origin}/api/v1/users/me`).then((response) => response.json());
    expect(profile.active_organization.role).toBe("admin");
    expect(session.user.email).toBe(profile.email);
  });

  it("keeps draft edits local and resets them with a fresh preview", async () => {
    const original = await fetch(postPath).then((response) => response.json());
    const changed = await fetch(postPath, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ brand_profile_id: profileId, default_text: "A preview-only edit" }),
    });
    expect(changed.ok).toBe(true);
    expect((await fetch(postPath).then((response) => response.json())).default_text).toBe(
      "A preview-only edit",
    );
    server.resetHandlers(...createPreviewHandlers());
    expect((await fetch(postPath).then((response) => response.json())).default_text).toBe(
      original.default_text,
    );
  });

  it("retains independent native publishing choices across a reordered multi-Channel draft update", async () => {
    const targets = [
      {
        platform_account_id: "e3000000-0000-4000-8000-000000000001",
        signature: null,
        provider_options: {
          facebook: {
            post_type: "ab_test",
            ab_test: { name: "Incomplete experiment", experiment_video_ids: [""] },
          },
        },
      },
      {
        platform_account_id: "e3000000-0000-4000-8000-000000000003",
        signature: "Saved footer",
        provider_options: {
          threads: { post_type: "poll", poll_attachment: { option_a: "First", option_b: "" } },
        },
      },
    ];
    await fetch(postPath, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ brand_profile_id: profileId, targets }),
    });
    const reordered = [
      targets[1],
      { ...targets[0], provider_options: { facebook: { post_type: "live" } } },
    ];
    const changed = await fetch(postPath, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ brand_profile_id: profileId, targets: reordered }),
    });
    expect(changed.status).toBe(200);
    const reopened: { targets: (typeof targets)[number][] } = await fetch(postPath).then(
      (response) => response.json(),
    );
    expect(
      reopened.targets.map((target) => ({
        platform_account_id: target.platform_account_id,
        provider_options: target.provider_options,
        signature: target.signature,
      })),
    ).toEqual(reordered);
  });

  it("returns a usable Asset after uploading bytes so the composer can attach and poll it", async () => {
    const session = await fetch(`${origin}/api/v1/asset-upload-sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        brand_profile_id: profileId,
        asset_type: "image",
        title: "Inbox photo",
        filename: "photo.jpg",
        content_type: "image/jpeg",
        file_size: 5,
      }),
    }).then((response) => response.json());
    const uploaded = await fetch(session.upload_session.single_upload.url, {
      method: "PUT",
      body: new Blob(["photo"], { type: "image/jpeg" }),
    });
    expect(uploaded.status).toBe(200);
    const completion = await fetch(
      `${origin}/api/v1/asset-upload-sessions/${session.upload_session.id}/complete`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
    );
    expect(completion.status).toBe(202);
    const asset = await completion.json();
    expect(asset).toMatchObject({
      id: session.asset.id,
      asset_type: "image",
      mime_type: "image/jpeg",
      status: "ready",
    });
    const polled = await fetch(`${origin}/api/v1/assets/${asset.id}`);
    expect(polled.status).toBe(200);
    const attached: Pick<Post, "attachments"> = await fetch(postPath, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ brand_profile_id: profileId, attachment_ids: [asset.id] }),
    }).then((response) => response.json());
    expect(attached.attachments.map((attachment) => attachment.asset.id)).toEqual([
      session.asset.id,
    ]);
  });

  it("serves the device consent preview without a backend", async () => {
    const issued = await fetch(`${origin}/api/auth/device/code`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: "melti-cli" }),
    }).then((response) => response.json());
    expect(issued).toMatchObject({
      expires_in: 600,
      interval: 5,
      user_code: "PRV234",
      verification_uri: `${origin}/device`,
      verification_uri_complete: `${origin}/device?user_code=PRV234`,
    });
    expect(
      await fetch(`${origin}/api/auth/device?user_code=PRV234`).then((response) => response.json()),
    ).toMatchObject({ client_id: "melti-cli", status: "pending", user_code: "PRV234" });
    expect((await fetch(`${origin}/api/auth/device/approve`, { method: "POST" })).status).toBe(200);
    expect((await fetch(`${origin}/api/auth/device/deny`, { method: "POST" })).status).toBe(200);
  });

  it("rejects requests outside the contract rather than contacting an upstream", async () => {
    const response = await fetch(`${origin}/api/v1/unhandled`, { method: "POST" });
    expect(response.status).toBe(501);
    expect((await response.json()).error.code).toBe("preview_unhandled");
  });

  it("removes a deleted sample without losing separately created or unrelated Posts", async () => {
    const before = await readAllPosts();
    const created: { id: string } = await fetch(`${origin}/api/v1/posts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ brand_profile_id: profileId, default_text: "Keep this sample" }),
    }).then((response) => response.json());
    expect((await fetch(postPath, { method: "DELETE" })).ok).toBe(true);
    expect((await fetch(postPath)).status).toBe(404);
    const remaining = await readAllPosts();
    expect(remaining.some((post) => post.id === postPath.split("/").at(-1))).toBe(false);
    expect(remaining.find((post) => post.id === created.id)?.default_text).toBe("Keep this sample");
    expect(
      remaining.map((post) => post.id).sort((left, right) => left.localeCompare(right)),
    ).toEqual(
      [
        ...before.filter((post) => post.id !== postPath.split("/").at(-1)).map((post) => post.id),
        created.id,
      ].sort((left, right) => left.localeCompare(right)),
    );
  });

  it("scopes exact error responses to one operation without mutating successful data", async () => {
    server.resetHandlers(
      ...createPreviewHandlers({ operationId: "updatePost", responseStatus: 422 }),
    );
    const original = await fetch(postPath).then((response) => response.json());
    const response = await fetch(postPath, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ brand_profile_id: profileId, default_text: "Must not be saved" }),
    });
    expect(response.status).toBe(422);
    expect((await response.json()).error.code).toBe("validation_error");
    expect((await fetch(postPath).then((response) => response.json())).default_text).toBe(
      original.default_text,
    );
    expect((await fetch(`${origin}/api/v1/users/me`)).status).toBe(200);
  });

  it("allows signed-out and second-factor journeys without real authentication", async () => {
    server.resetHandlers(...createPreviewHandlers({ scenario: "two-factor" }));
    expect(
      await fetch(`${origin}/api/auth/get-session`).then((response) => response.json()),
    ).toBeNull();
    const challenge = await fetch(`${origin}/api/auth/sign-in/email`, { method: "POST" }).then(
      (response) => response.json(),
    );
    expect(challenge.twoFactorRedirect).toBe(true);
    await fetch(`${origin}/api/auth/two-factor/verify-totp`, { method: "POST" });
    const profile = await fetch(`${origin}/api/v1/users/me`).then((response) => response.json());
    expect(
      (await fetch(`${origin}/api/auth/get-session`).then((response) => response.json())).user
        .email,
    ).toBe(profile.email);
  });

  it("reports setup status with the contract deployment mode", async () => {
    server.resetHandlers(...createPreviewHandlers({ scenario: "first-run" }));
    expect(
      await fetch(`${origin}/api/auth/setup-status`).then((response) => response.json()),
    ).toEqual({ initialized: false, deploymentMode: "selfhost" });
  });

  it("keeps first-run progress until completion and resets it with the preview", async () => {
    server.resetHandlers(...createPreviewHandlers({ scenario: "first-run" }));
    expect((await fetch(`${origin}/api/v1/onboarding`)).status).toBe(401);
    await fetch(`${origin}/api/auth/sign-up/email`, { method: "POST" });
    expect(
      await fetch(`${origin}/api/v1/onboarding`).then((response) => response.json()),
    ).toMatchObject({
      status: "in_progress",
      completed_at: null,
    });
    await fetch(`${origin}/api/v1/onboarding`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ step: "ready" }),
    });
    expect(
      await fetch(`${origin}/api/v1/onboarding`).then((response) => response.json()),
    ).toMatchObject({
      status: "in_progress",
      step: "ready",
    });
    await fetch(`${origin}/api/v1/onboarding/complete`, { method: "POST" });
    const completed = await fetch(`${origin}/api/v1/onboarding`).then((response) =>
      response.json(),
    );
    expect(completed).toMatchObject({ status: "completed", step: "ready" });
    await fetch(`${origin}/api/v1/onboarding/complete`, { method: "POST" });
    expect(await fetch(`${origin}/api/v1/onboarding`).then((response) => response.json())).toEqual(
      completed,
    );
    server.resetHandlers(...createPreviewHandlers({ scenario: "first-run" }));
    await fetch(`${origin}/api/auth/sign-up/email`, { method: "POST" });
    expect(
      await fetch(`${origin}/api/v1/onboarding`).then((response) => response.json()),
    ).toMatchObject({
      status: "in_progress",
      step: "improvement",
      completed_at: null,
    });
  });

  it("exposes failed publication and expired Channel recovery states from the shared examples", async () => {
    server.resetHandlers(...createPreviewHandlers({ scenario: "publication-failed" }));
    const post = await fetch(`${origin}/api/v1/posts`)
      .then((response) => response.json())
      .then((body: { posts: Post[] }) => body.posts.find((post) => post.distributions.length > 0));
    expect(post?.status).toBe("active");
    expect(post?.distributions[0]?.status).toBe("failed");
    expect(post?.distributions[0]?.failure?.retryable).toBe(true);
    server.resetHandlers(...createPreviewHandlers({ scenario: "channel-expired" }));
    const channels = await fetch(`${origin}/api/v1/platforms`).then((response) => response.json());
    expect(channels.accounts[0].connection_status).toBe("reconnect_required");
  });

  it("keeps seeded workspace identities coherent across pagination, Channels, Queues, and calendar events", async () => {
    const posts = await readAllPosts();
    const ids = posts.map((post: { id: string }) => post.id);
    expect(new Set(ids).size).toBe(ids.length);
    const profiles: { profiles: { id: string }[] } = await fetch(
      `${origin}/api/v1/brand-profiles`,
    ).then((response) => response.json());
    const accounts: { accounts: { id: string }[] } = await fetch(`${origin}/api/v1/platforms`).then(
      (response) => response.json(),
    );
    const queues: { items: { brand_profile_id: string }[] } = await fetch(
      `${origin}/api/v1/queues`,
    ).then((response) => response.json());
    const profileIds = new Set(profiles.profiles.map((profile) => profile.id));
    const accountIds = new Set(accounts.accounts.map((account) => account.id));
    for (const post of posts) {
      expect(profileIds.has(post.brand_profile_id)).toBe(true);
      for (const distribution of post.distributions) {
        expect(distribution.post_id).toBe(post.id);
        expect(distribution.brand_profile_id).toBe(post.brand_profile_id);
        expect(
          typeof distribution.platform_account_id === "string" &&
            accountIds.has(distribution.platform_account_id),
        ).toBe(true);
      }
    }
    expect(posts.some((post) => post.status === "draft")).toBe(true);
    for (const status of ["scheduled", "published", "failed"])
      expect(
        posts.some((post) =>
          post.distributions.some(
            (distribution: { status: string }) => distribution.status === status,
          ),
        ),
      ).toBe(true);
    expect(
      [...new Set(queues.items.map((queue) => queue.brand_profile_id))].sort((left, right) =>
        left.localeCompare(right),
      ),
    ).toEqual([...profileIds].sort((left, right) => left.localeCompare(right)));
    const calendar = await fetch(`${origin}/api/v1/calendar`).then((response) => response.json());
    for (const event of calendar.events) {
      const post = posts.find((post) => post.id === event.post_id);
      expect(post).toBeDefined();
      const distribution = post?.distributions.find(
        (distribution: { id: string }) => distribution.id === event.id,
      );
      expect(distribution).toBeDefined();
      expect(distribution?.scheduled_at).toBe(event.scheduled_at);
    }
  });
});
