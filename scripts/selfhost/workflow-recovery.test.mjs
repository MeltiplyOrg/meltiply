import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { recoverWorkflowInstances, replyInstanceId } from "./workflow-recovery.mjs";

test("instance identity derives from the outbox event the way the dispatcher creates it", async () => {
  const dispatcher = await readFile(
    resolve(import.meta.dirname, "../../workers/automation/src/effect/services.ts"),
    "utf8",
  );
  assert.match(dispatcher, /id: `reply-\$\{message\.event_id\}`/);
  assert.equal(
    replyInstanceId("1f5c4f3e-8d7a-4b8f-9a2c-3e5d6f7a8b9c"),
    "reply-1f5c4f3e-8d7a-4b8f-9a2c-3e5d6f7a8b9c",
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

test("recovery enumerates recent reply events once and posts every instance id", async () => {
  const rows = [{ id: "a" }, { id: "b" }];
  const client = fakeClient(rows);
  const diagnostics = fakeDiagnostics({ recovered: 2, instances: [] });
  const result = await recoverWorkflowInstances(client, diagnostics);
  assert.equal(client.queries.length, 1);
  assert.match(client.queries[0].text, /topic = 'comment\.reply\.requested'/);
  assert.deepEqual(diagnostics.posts[0].body, {
    action: "workflow-recover",
    instanceIds: ["reply-a", "reply-b"],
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

test("recovery fails when the runtime rejects the re-arm command", async () => {
  const client = fakeClient([{ id: "a" }]);
  const diagnostics = {
    async fetch() {
      return { ok: false, json: async () => ({}) };
    },
  };
  await assert.rejects(recoverWorkflowInstances(client, diagnostics), /Workflow recovery failed/);
});
