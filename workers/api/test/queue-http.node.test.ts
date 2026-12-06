import type { components } from "@meltiply/contracts/schema";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";

import type { PublishingQueueApiService } from "../src/publishing-queue-service";
import { createPublishingQueueApiService } from "../src/publishing-queue-service";
import {
  FakePublishingQueueRepository,
  FakePublishingQueueStore,
} from "../src/repositories/fake-publishing-queue-repository";
import {
  brandProfileId,
  envelope,
  noKey,
  organizationId,
  postId,
  queueId,
  recorderOf,
  type RequestBody,
  send,
  unexpected,
  type Role,
} from "../test-support/http";

const recording = recorderOf<PublishingQueueApiService>();

const NOW = new Date("2026-02-01T00:00:00.000Z");
const createdId = "00000000-0000-4000-8000-000000000602";
const secondId = "00000000-0000-4000-8000-000000000603";
const otherProfile = "00000000-0000-4000-8000-000000000112";
const distributionId = "00000000-0000-4000-8000-000000000301";
const slot = { time: "09:00", weekday: 1 };

const queue = (id: string) => ({
  brand_profile_id: brandProfileId,
  created_at: "2026-01-01T00:00:00.000Z",
  id,
  name: "Weekly",
  slots: [slot],
  timezone: "UTC",
  updated_at: "2026-01-01T00:00:00.000Z",
});
const configuration = {
  brand_profile_id: brandProfileId,
  name: "Daily",
  slots: [{ time: "10:00", weekday: 2 }],
  timezone: "Europe/Paris",
};
const post: components["schemas"]["Post"] = {
  analytics: null,
  attachments: [],
  brand_profile_id: brandProfileId,
  created_at: "2026-01-01T00:00:00.000Z",
  default_text: "Launch",
  distribution_analytics: [],
  distributions: [{ id: distributionId, status: "scheduled" } as never],
  id: postId,
  org_id: organizationId,
  queue_membership: {
    assigned_at: "2026-02-02T09:00:00.000Z",
    queue_id: queueId,
    queue_name: "Weekly",
  },
  revision: 0,
  status: "active",
  targets: [],
  title: "Launch",
  updated_at: "2026-01-01T00:00:00.000Z",
};
const scope = { brand_profile_id: brandProfileId };

function stored() {
  const store = new FakePublishingQueueStore(
    () => NOW,
    () => createdId,
  );
  for (const role of ["admin", "editor", "viewer"] satisfies Role[]) {
    store.members.push({ organizationId, role, subject: role });
  }
  const profile = {
    color: "#b91c1c",
    created_at: NOW.toISOString(),
    deleted_at: null,
    description: null,
    id: brandProfileId,
    name: "Alpha",
    org_id: organizationId,
    purge_at: null,
    updated_at: NOW.toISOString(),
  };
  store.brandProfiles.push(profile, { ...profile, id: otherProfile, name: "Beta" });
  store.queues.push(
    { ...queue(queueId), deleted_at: null, org_id: organizationId },
    { ...queue(secondId), deleted_at: null, org_id: organizationId },
  );
  store.posts.push({ org_id: organizationId, post: structuredClone(post) });
  store.memberships.push({ post_id: postId, queue_id: queueId, released_at: null });
  store.distributions.push({
    id: distributionId,
    owned: false,
    post_id: postId,
    status: "scheduled",
  });
  store.publishCommands.push({ aggregate_id: distributionId, state: "pending" });
  const service = createPublishingQueueApiService({
    repository: () => new FakePublishingQueueRepository(store),
  });
  return { dependencies: { publishingQueueService: service }, store };
}

const unreached: Pick<PublishingQueueApiService, never> & PublishingQueueApiService = {
  createQueue: unexpected,
  deleteQueue: unexpected,
  get: unexpected,
  list: unexpected,
  removePost: unexpected,
  updateQueue: unexpected,
};
const guarded = { publishingQueueService: unreached };

const badRequest = (message: string) => envelope("invalid_request", message);
const unprocessable = (message: string) => envelope("validation_error", message);
const refused = envelope("forbidden_role", "Your Workspace role cannot perform this Queue action.");
const queuePath = `/api/v1/queues/${queueId}`;
const removePath = `${queuePath}/posts/${postId}`;

describe("Queues HTTP contract", () => {
  describe("listQueues", () => {
    const list = (query: string, role: Role = "viewer") =>
      send({ dependencies: stored().dependencies, path: `/api/v1/queues${query}`, role });

    it("lists the Queues of a Brand Profile for every Workspace role", async () => {
      for (const role of ["admin", "editor", "viewer"] satisfies Role[]) {
        const response = await list(`?brand_profile_id=${brandProfileId}`, role);
        expect([response.status, JSON.parse(response.text).items.length]).toEqual([200, 2]);
      }
    });

    it("pages with a limit and a cursor", async () => {
      const firstPage = await list(`?brand_profile_id=${brandProfileId}&limit=1`);
      const secondPage = await list(
        `?brand_profile_id=${brandProfileId}&limit=1&cursor=${queueId}`,
      );
      expect(JSON.parse(firstPage.text)).toEqual({ items: [queue(queueId)], next_cursor: queueId });
      expect(JSON.parse(secondPage.text)).toEqual({ items: [queue(secondId)], next_cursor: null });
    });

    it("defaults to twenty rows and forwards the scope", async () => {
      const listed = recording("list", () => Effect.succeed({ items: [], next_cursor: null }));
      await send({
        dependencies: { publishingQueueService: { ...unreached, list: listed } },
        path: `/api/v1/queues?brand_profile_id=${brandProfileId}`,
      });
      expect(listed.calls[0]?.slice(2)).toEqual([brandProfileId, 20, undefined]);
    });

    it.each([
      ["a missing Brand Profile", "", "brand_profile_id must be a valid UUID."],
      ["an empty Brand Profile", "?brand_profile_id=", "brand_profile_id must be a valid UUID."],
      [
        "a malformed Brand Profile",
        "?brand_profile_id=nope",
        "brand_profile_id must be a valid UUID.",
      ],
      [
        "a limit of zero",
        `?brand_profile_id=${brandProfileId}&limit=0`,
        "limit must be between 1 and 100.",
      ],
      [
        "a limit above one hundred",
        `?brand_profile_id=${brandProfileId}&limit=101`,
        "limit must be between 1 and 100.",
      ],
      [
        "a non-integer limit",
        `?brand_profile_id=${brandProfileId}&limit=x`,
        "limit must be an integer.",
      ],
      [
        "a malformed cursor",
        `?brand_profile_id=${brandProfileId}&cursor=nope`,
        "cursor must be a valid UUID.",
      ],
      [
        "an empty cursor",
        `?brand_profile_id=${brandProfileId}&cursor=`,
        "cursor must be a valid UUID.",
      ],
    ])("answers %s with a 400", async (_example, query, message) => {
      const response = await send({ dependencies: guarded, path: `/api/v1/queues${query}` });
      expect([response.status, response.text]).toEqual([400, badRequest(message)]);
    });

    it("reports the Brand Profile before the limit and the limit before the cursor", async () => {
      const profileFirst = await send({
        dependencies: guarded,
        path: "/api/v1/queues?brand_profile_id=x&limit=x&cursor=x",
      });
      const limitFirst = await send({
        dependencies: guarded,
        path: `/api/v1/queues?brand_profile_id=${brandProfileId}&limit=x&cursor=x`,
      });
      expect([profileFirst.text, limitFirst.text]).toEqual([
        badRequest("brand_profile_id must be a valid UUID."),
        badRequest("limit must be an integer."),
      ]);
    });

    it("answers an unknown Brand Profile with the service's 404", async () => {
      const response = await list(`?brand_profile_id=${"00000000-0000-4000-8000-000000000999"}`);
      expect([response.status, response.text]).toEqual([
        404,
        envelope("brand_profile_not_found", "The brand profile was not found."),
      ]);
    });
  });

  describe("getQueue", () => {
    it("returns a Queue to every role and 404s an unknown one", async () => {
      const { dependencies } = stored();
      const found = await send({ dependencies, path: queuePath, role: "viewer" });
      const missing = await send({
        dependencies,
        path: "/api/v1/queues/00000000-0000-4000-8000-000000000999",
      });
      expect([found.status, JSON.parse(found.text)]).toEqual([200, queue(queueId)]);
      expect([missing.status, missing.text]).toEqual([
        404,
        envelope("not_found", "The Queue was not found in this Brand Profile."),
      ]);
    });

    it("rejects a malformed Queue id", async () => {
      const response = await send({ dependencies: guarded, path: "/api/v1/queues/nope" });
      expect([response.status, response.text]).toEqual([
        400,
        badRequest("queue_id must be a valid UUID."),
      ]);
    });
  });

  describe("createQueue", () => {
    const create = (
      body: RequestBody,
      options: {
        dependencies?: ReturnType<typeof stored>["dependencies"];
        key?: string | null;
        role?: Role;
      } = {},
    ) =>
      send({
        body,
        dependencies: options.dependencies ?? stored().dependencies,
        key: options.key,
        method: "POST",
        path: "/api/v1/queues",
        role: options.role,
      });

    it("creates a Queue as a Workspace Admin", async () => {
      const response = await create({ ...configuration, name: "  Daily  " });
      expect(response.status).toBe(201);
      expect(JSON.parse(response.text)).toEqual({
        ...configuration,
        created_at: NOW.toISOString(),
        id: createdId,
        updated_at: NOW.toISOString(),
      });
      expect(response.headers.get("Idempotency-Replayed")).toBeNull();
    });

    it.each(["editor", "viewer"] satisfies Role[])("refuses a %s", async (role) => {
      const response = await create(configuration, { role });
      expect([response.status, response.text]).toEqual([403, refused]);
    });

    it("replays a repeated key and rejects the same key with a different payload", async () => {
      const { dependencies } = stored();
      await create(configuration, { dependencies });
      const replay = await create(configuration, { dependencies });
      const changed = await create({ ...configuration, name: "Other" }, { dependencies });
      expect([replay.status, replay.headers.get("Idempotency-Replayed")]).toEqual([201, "true"]);
      expect([changed.status, changed.text]).toEqual([
        409,
        envelope(
          "idempotency_conflict",
          "The Idempotency-Key was already used with a different request.",
        ),
      ]);
    });

    it.each([
      [
        "a blank name",
        { ...configuration, name: "   " },
        "name: Too small: expected string to have >=1 characters",
      ],
      [
        "a name of 101 characters",
        { ...configuration, name: "n".repeat(101) },
        "name: Too big: expected string to have <=100 characters",
      ],
      [
        "a numeric name",
        { ...configuration, name: 5 },
        "name: Invalid input: expected string, received number",
      ],
      [
        "an unsupported timezone",
        { ...configuration, timezone: "Not/A_Zone" },
        "timezone: Use a supported IANA timezone",
      ],
      [
        "a UTC-offset timezone",
        { ...configuration, timezone: "+02:00" },
        "timezone: Use a supported IANA timezone",
      ],
      [
        "no slots",
        { ...configuration, slots: [] },
        "slots: Too small: expected array to have >=1 items",
      ],
      [
        "169 slots",
        {
          ...configuration,
          slots: Array.from({ length: 169 }, (_, index) => ({
            time: `${String(Math.floor(index / 7)).padStart(2, "0")}:00`,
            weekday: index % 7,
          })),
        },
        "slots: Too big: expected array to have <=168 items",
      ],
      ["a repeated slot", { ...configuration, slots: [slot, slot] }, "slots: Slots must be unique"],
      [
        "a weekday of 7",
        { ...configuration, slots: [{ time: "09:00", weekday: 7 }] },
        "slots.0.weekday: Too big: expected number to be <=6",
      ],
      [
        "a time of 24:00",
        { ...configuration, slots: [{ time: "24:00", weekday: 1 }] },
        "slots.0.time: Invalid string: must match pattern /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/",
      ],
      [
        "an unknown slot field",
        { ...configuration, slots: [{ ...slot, extra: 1 }] },
        'slots.0: Unrecognized key: "extra"',
      ],
      ["an unknown field", { ...configuration, extra: 1 }, ': Unrecognized key: "extra"'],
      [
        "a malformed Brand Profile",
        { ...configuration, brand_profile_id: "nope" },
        "brand_profile_id: Invalid UUID",
      ],
    ])("answers %s with a 422 listing the schema issues", async (_example, body, message) => {
      const response = await send({
        body,
        dependencies: guarded,
        method: "POST",
        path: "/api/v1/queues",
      });
      expect([response.status, response.text]).toEqual([422, unprocessable(message)]);
    });

    it("joins every issue and checks the body before the key", async () => {
      const everything = await send({
        body: {},
        dependencies: guarded,
        method: "POST",
        path: "/api/v1/queues",
      });
      const keyless = await send({
        body: configuration,
        dependencies: guarded,
        key: null,
        method: "POST",
        path: "/api/v1/queues",
      });
      expect(everything.text).toBe(
        unprocessable(
          "brand_profile_id: Invalid input: expected string, received undefined; name: Invalid input: expected string, received undefined; timezone: Invalid input: expected string, received undefined; slots: Invalid input: expected array, received undefined",
        ),
      );
      expect(keyless.text).toBe(noKey);
    });

    it.each([
      ["malformed JSON", "{"],
      ["a JSON array", "[]"],
      ["a JSON null", "null"],
    ])("answers %s with a 400 before any schema check", async (_example, body) => {
      const response = await send({
        body,
        dependencies: guarded,
        method: "POST",
        path: "/api/v1/queues",
      });
      expect([response.status, response.text]).toEqual([
        400,
        badRequest("The request body must be valid JSON."),
      ]);
    });
  });

  describe("updateQueue", () => {
    const update = (
      body: RequestBody,
      role: Role = "admin",
      dependencies = stored().dependencies,
    ) => send({ body, dependencies, method: "PATCH", path: queuePath, role });

    it("changes only the supplied fields", async () => {
      const response = await update({ brand_profile_id: brandProfileId, name: " Renamed " });
      expect([response.status, JSON.parse(response.text).name]).toEqual([200, "Renamed"]);
      const keep = await update({ brand_profile_id: brandProfileId });
      expect(JSON.parse(keep.text)).toMatchObject({
        name: "Weekly",
        timezone: "UTC",
        slots: [slot],
      });
    });

    it.each(["editor", "viewer"] satisfies Role[])("refuses a %s", async (role) => {
      const response = await update({ brand_profile_id: brandProfileId, name: "x" }, role);
      expect([response.status, response.text]).toEqual([403, refused]);
    });

    it("replays a repeated key", async () => {
      const { dependencies } = stored();
      const body = { brand_profile_id: brandProfileId, name: "Again" };
      await update(body, "admin", dependencies);
      const replay = await update(body, "admin", dependencies);
      expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    });

    it.each([
      [
        "a missing Brand Profile",
        { name: "x" },
        "brand_profile_id: Invalid input: expected string, received undefined",
      ],
      [
        "a blank name",
        { brand_profile_id: brandProfileId, name: "" },
        "name: Too small: expected string to have >=1 characters",
      ],
      [
        "an unsupported timezone",
        { brand_profile_id: brandProfileId, timezone: "nope" },
        "timezone: Use a supported IANA timezone",
      ],
      [
        "an unknown field",
        { brand_profile_id: brandProfileId, extra: 1 },
        ': Unrecognized key: "extra"',
      ],
    ])("answers %s with a 422", async (_example, body, message) => {
      const response = await send({
        body,
        dependencies: guarded,
        method: "PATCH",
        path: queuePath,
      });
      expect([response.status, response.text]).toEqual([422, unprocessable(message)]);
    });

    it("checks the Queue id before the body", async () => {
      const response = await send({
        body: "{",
        dependencies: guarded,
        method: "PATCH",
        path: "/api/v1/queues/nope",
      });
      expect(response.text).toBe(badRequest("queue_id must be a valid UUID."));
    });
  });

  describe("deleteQueue", () => {
    const retire = (
      body: RequestBody = scope,
      role: Role = "admin",
      dependencies = stored().dependencies,
      key: string | null = "key-1",
    ) => send({ body, dependencies, key, method: "DELETE", path: queuePath, role });

    it("retires an empty Queue with a 204 and no body", async () => {
      const { dependencies, store } = stored();
      store.memberships.length = 0;
      const response = await retire(scope, "admin", dependencies);
      expect([response.status, response.text]).toEqual([204, ""]);
      expect(response.headers.get("Idempotency-Replayed")).toBeNull();
      const replay = await retire(scope, "admin", dependencies);
      expect([replay.status, replay.headers.get("Idempotency-Replayed")]).toEqual([204, "true"]);
    });

    it("refuses a Queue that still holds pending Posts", async () => {
      const response = await retire();
      expect([response.status, JSON.parse(response.text).error.code]).toEqual([
        409,
        "queue_has_pending_posts",
      ]);
    });

    it.each(["editor", "viewer"] satisfies Role[])("refuses a %s", async (role) => {
      const response = await retire(scope, role);
      expect([response.status, response.text]).toEqual([403, refused]);
    });

    it.each([
      [
        "a missing Brand Profile",
        {},
        "brand_profile_id: Invalid input: expected string, received undefined",
      ],
      [
        "a numeric Brand Profile",
        { brand_profile_id: 5 },
        "brand_profile_id: Invalid input: expected string, received number",
      ],
      ["an unknown field", { ...scope, x: 1 }, ': Unrecognized key: "x"'],
    ])("answers %s with a 422 listing the schema issues", async (_example, body, message) => {
      const response = await send({
        body,
        dependencies: guarded,
        method: "DELETE",
        path: queuePath,
      });
      expect([response.status, response.text]).toEqual([422, unprocessable(message)]);
    });

    it("requires a JSON body and an Idempotency-Key", async () => {
      const noBody = await send({ dependencies: guarded, method: "DELETE", path: queuePath });
      const keyless = await retire(scope, "admin", stored().dependencies, null);
      expect([noBody.status, noBody.text]).toEqual([
        400,
        badRequest("The request body must be valid JSON."),
      ]);
      expect(keyless.text).toBe(noKey);
    });
  });

  describe("removePostFromQueue", () => {
    const remove = (
      role: Role = "editor",
      dependencies = stored().dependencies,
      body: RequestBody = scope,
      path = removePath,
    ) => send({ body, dependencies, method: "DELETE", path, role });

    it.each(["admin", "editor"] satisfies Role[])(
      "lets a %s release a scheduled Post",
      async (role) => {
        const { dependencies, store } = stored();
        const response = await remove(role, dependencies);
        expect(response.status).toBe(200);
        expect(JSON.parse(response.text)).toMatchObject({ id: postId, queue_membership: null });
        expect(store.memberships[0]?.released_at).toBe(NOW.toISOString());
      },
    );

    it("refuses a viewer, who may still read Queues", async () => {
      const { dependencies } = stored();
      const response = await remove("viewer", dependencies);
      const read = await send({ dependencies, path: queuePath, role: "viewer" });
      expect([response.status, response.text, read.status]).toEqual([403, refused, 200]);
    });

    it("leaves Queue configuration to Admins while Editors keep removal", async () => {
      const { dependencies } = stored();
      const edit = await send({
        body: { brand_profile_id: brandProfileId, name: "x" },
        dependencies,
        method: "PATCH",
        path: queuePath,
        role: "editor",
      });
      const release = await remove("editor", dependencies);
      expect([edit.status, release.status]).toEqual([403, 200]);
    });

    it("replays a repeated key", async () => {
      const { dependencies } = stored();
      await remove("editor", dependencies);
      const replay = await remove("editor", dependencies);
      expect([replay.status, replay.headers.get("Idempotency-Replayed")]).toEqual([200, "true"]);
    });

    it("answers a Post of another Brand Profile with 404", async () => {
      const response = await remove("editor", stored().dependencies, {
        brand_profile_id: otherProfile,
      });
      expect([response.status, JSON.parse(response.text).error.code]).toEqual([404, "not_found"]);
    });

    it("uses one fixed message for any body fault", async () => {
      const fixed = unprocessable("Supply only the owning brand_profile_id.");
      for (const body of [
        {},
        { brand_profile_id: "nope" },
        { ...scope, extra: 1 },
        { brand_profile_id: 5 },
      ]) {
        const response = await send({
          body,
          dependencies: guarded,
          method: "DELETE",
          path: removePath,
        });
        expect([response.status, response.text]).toEqual([422, fixed]);
      }
    });

    it("checks the Queue id, then the Post id, then the body", async () => {
      const badQueue = await send({
        body: "{",
        dependencies: guarded,
        method: "DELETE",
        path: `/api/v1/queues/nope/posts/nope`,
      });
      const badPost = await send({
        body: "{",
        dependencies: guarded,
        method: "DELETE",
        path: `${queuePath}/posts/nope`,
      });
      const badBody = await send({
        body: "{",
        dependencies: guarded,
        method: "DELETE",
        path: removePath,
      });
      expect([badQueue.text, badPost.text, badBody.text]).toEqual([
        badRequest("queue_id must be a valid UUID."),
        badRequest("post_id must be a valid UUID."),
        badRequest("The request body must be valid JSON."),
      ]);
    });
  });
});
