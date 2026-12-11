import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  assetInstanceId,
  recoverWorkflowInstances,
  replyInstanceId,
} from "./workflow-recovery.mjs";

test("instance identity derives from the outbox event the way the dispatcher creates it", async () => {
  const dispatcher = await readFile(
    resolve(import.meta.dirname, "../../workers/automation/src/effect/services.ts"),
    "utf8",
  );
  assert.match(dispatcher, /id: `reply-\$\{message\.event_id\}`/);
  assert.match(dispatcher, /id: `asset-\$\{message\.event_id\}`/);
  assert.equal(
    replyInstanceId("1f5c4f3e-8d7a-4b8f-9a2c-3e5d6f7a8b9c"),
    "reply-1f5c4f3e-8d7a-4b8f-9a2c-3e5d6f7a8b9c",
  );
  assert.equal(
    assetInstanceId("1f5c4f3e-8d7a-4b8f-9a2c-3e5d6f7a8b9c"),
    "asset-1f5c4f3e-8d7a-4b8f-9a2c-3e5d6f7a8b9c",
  );
});

function fakeClient(rows) {
  const queries = [];
  return {
    queries,
    async query(text, values) {
      queries.push({ text, values });
      return { rows };
    },
  };
}

function fakeDiagnostics(result) {
  const posts = [];
  return {
    posts,
    async fetch(url, init) {
      posts.push({ url, body: JSON.parse(init.body) });
      return {
        ok: true,
        json: async () => result,
      };
    },
  };
}

test("recovery enumerates recent reply and asset events once and posts every instance id", async () => {
  const rows = [
    { id: "a", topic: "comment.reply.requested" },
    { id: "b", topic: "asset.processing.requested" },
  ];
  const client = fakeClient(rows);
  const diagnostics = fakeDiagnostics({ recovered: 2, instances: [] });
  const result = await recoverWorkflowInstances(client, diagnostics);
  assert.equal(client.queries.length, 1);
  assert.match(
    client.queries[0].text,
    /topic IN \('comment\.reply\.requested', 'asset\.processing\.requested'\)/,
  );
  assert.deepEqual(diagnostics.posts[0].body, {
    action: "workflow-recover",
    instanceIds: ["reply-a", "asset-b"],
  });
  assert.equal(result.recovered, 2);
});

test("recovery submits every event within the diagnostics request limit", async () => {
  const ids = Array.from({ length: 501 }, (_, index) => String(index));
  const client = fakeClient(ids.map((id) => ({ id })));
  const seen = [];
  const diagnostics = {
    async fetch(_url, init) {
      const { instanceIds } = JSON.parse(init.body);
      if (instanceIds.length > 500) return new Response(null, { status: 400 });
      seen.push(...instanceIds);
      return Response.json({ recovered: instanceIds.length, instances: [] });
    },
  };
  assert.equal((await recoverWorkflowInstances(client, diagnostics)).recovered, ids.length);
  assert.deepEqual(
    seen,
    ids.map((id) => `reply-${id}`),
  );
});

test("recovery skips the runtime round trip when no reply events exist", async () => {
  const client = fakeClient([]);
  const diagnostics = fakeDiagnostics({ recovered: 0, instances: [] });
  const result = await recoverWorkflowInstances(client, diagnostics);
  assert.equal(diagnostics.posts.length, 0);
  assert.deepEqual(result, { recovered: 0, instances: [] });
});

test("recovery preserves completed results when a later request fails", async (t) => {
  const client = fakeClient(Array.from({ length: 501 }, (_, index) => ({ id: String(index) })));
  const failed = { id: "reply-0", outcome: "failed", error: "instance unavailable" };
  await t.test("non-OK response", () => checkFailure(() => new Response(null, { status: 503 })));
  await t.test("invalid JSON", () => checkFailure(() => new Response("{")));
  await t.test("failed fetch", () =>
    checkFailure(() => {
      throw new Error("diagnostics unavailable");
    }),
  );

  async function checkFailure(fail) {
    let calls = 0;
    const diagnostics = {
      async fetch() {
        if (++calls === 1) return Response.json({ recovered: 499, instances: [failed] });
        return fail();
      },
    };
    const result = await recoverWorkflowInstances(client, diagnostics);
    assert.equal(result.recovered, 499);
    assert.deepEqual(result.instances, [failed]);
    assert.match(result.error, /Workflow recovery batch failed/);
  }
});
