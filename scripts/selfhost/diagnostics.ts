import { setTimeout } from "node:timers/promises";
import { z } from "zod";
import { errorMessage } from "../../packages/domain/src/index";
// Bun's isolated linker scopes workspace packages to their declaring workspace.
import {
  createObjectStoreFromEnv,
  type ConfiguredObjectStore,
  type ObjectStorageEnv,
} from "../../packages/storage/src/index";
import type { ApiPlatformBindings } from "../../workers/api/src/bindings";
import type { AutomationEnv } from "../../workers/automation/src/env";

type DiagnosticEnv = AutomationEnv &
  ObjectStorageEnv &
  Pick<ApiPlatformBindings, "OAUTH_STATE"> &
  Required<Pick<AutomationEnv, "REPLY_WORKFLOW" | "ASSET_WORKFLOW">>;
const commandSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.enum(["probe-write", "probe-read"]),
      id: z.uuid(),
      organizationId: z.uuid(),
    })
    .strict(),
  z
    .object({
      action: z.literal("workflow-recover"),
      instanceIds: z.array(z.string().min(1).max(200)).max(500),
    })
    .strict(),
  z
    .object({ action: z.literal("workflow-probe-write"), id: z.uuid(), organizationId: z.uuid() })
    .strict(),
  z.object({ action: z.literal("workflow-probe-read"), id: z.uuid() }).strict(),
]);

const terminalWorkflowStatuses = new Set(["complete", "errored", "terminated"]);

async function writeMarker(store: ConfiguredObjectStore, key: string): Promise<void> {
  const upload = await store.createMultipartUpload(key, "application/octet-stream");
  await upload.complete([await upload.uploadPart(1, new TextEncoder().encode(key))]);
}

// The workflow engine never re-runs an instance whose workerd process stopped
// while it slept between step retries. Nothing inside the runtime revives it,
// so the host re-arms every instance once at startup, when no instance can be
// mid-execution: pause then resume re-runs the engine init, which replays the
// memoized steps and sleeps only the remainder of any backoff.
async function rearmInstance(env: DiagnosticEnv, instanceId: string) {
  let instance;
  try {
    instance = instanceId.startsWith("asset-")
      ? await env.ASSET_WORKFLOW.get(instanceId)
      : await env.REPLY_WORKFLOW.get(instanceId);
  } catch {
    return { id: instanceId, outcome: "missing" };
  }
  const before = await instance.status();
  if (terminalWorkflowStatuses.has(before.status)) {
    return { id: instanceId, before: before.status, outcome: "terminal" };
  }
  try {
    await instance.pause();
  } catch (error) {
    if ((await instance.status()).status !== "complete") throw error;
    return { id: instanceId, before: before.status, outcome: "terminal" };
  }
  try {
    await instance.resume();
  } catch (error) {
    if ((await instance.status()).status === "complete")
      return { id: instanceId, before: before.status, outcome: "terminal" };
    throw error;
  }
  const after = await instance.status();
  return { id: instanceId, before: before.status, after: after.status, outcome: "rearmed" };
}

function replyProbePayload(id: string, organizationId: string) {
  return {
    type: "reply.workflow" as const,
    version: 1 as const,
    event_id: id,
    comment_id: id,
    organization_id: organizationId,
  };
}

async function subscribeToProbeAttempts(workflow: WorkflowInstance) {
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      return await workflow.subscribe({ filter: ["attempt_errored"] });
    } catch (error) {
      if (Date.now() >= deadline || !errorMessage(error, "").includes("instance.not_found")) {
        throw error;
      }
      await setTimeout(50);
    }
  }
}

async function observeProbeRetry(workflow: WorkflowInstance) {
  const subscription = await subscribeToProbeAttempts(workflow);
  const timeout = new AbortController();
  try {
    const next = await Promise.race([
      subscription.next(),
      setTimeout(30000, undefined, { signal: timeout.signal }),
    ]);
    if (!next || next.done || next.value.type !== "attempt_errored") {
      throw new Error("Reply Workflow probe did not record a failed attempt");
    }
    return next.value;
  } finally {
    timeout.abort();
    subscription[Symbol.dispose]();
  }
}

async function rearmInstances(env: DiagnosticEnv, instanceIds: readonly string[]) {
  const instances = [];
  let recovered = 0;
  for (const id of instanceIds) {
    try {
      const instance = await rearmInstance(env, id);
      if (instance.outcome === "rearmed") recovered++;
      instances.push(instance);
    } catch (error) {
      instances.push({ id, outcome: "failed", error: errorMessage(error, "re-arm failed") });
    }
  }
  return { recovered, instances };
}

export default {
  async fetch(request: Request, env: DiagnosticEnv): Promise<Response> {
    const command = commandSchema.parse(await request.json());
    if (command.action === "workflow-recover") {
      return Response.json(await rearmInstances(env, command.instanceIds));
    }
    if (command.action === "workflow-probe-write") {
      const workflow = await env.REPLY_WORKFLOW.create({
        id: `reply-${command.id}`,
        params: replyProbePayload(command.id, command.organizationId),
      });
      const retry = await observeProbeRetry(workflow);
      return Response.json({ prepared: true, workflowId: workflow.id, retry });
    }
    if (command.action === "workflow-probe-read") {
      const workflow = await env.REPLY_WORKFLOW.get(`reply-${command.id}`);
      return Response.json(await workflow.status());
    }
    const { action, id, organizationId } = command;
    const key = `_selfhost-diagnostics/${id}`;
    const state = env.OAUTH_STATE.get(env.OAUTH_STATE.idFromName(key));
    const workflowId = `diagnostic-${id}`;
    const store = createObjectStoreFromEnv(env);
    if (action === "probe-write") {
      await writeMarker(store, key);
      await state.create(key, {
        organization_id: organizationId,
        user_id: id,
        provider: "facebook",
        redirect_path: "/diagnostic",
        expires_at: Date.now() + 600000,
      });
      const workflow = await env.REPLY_WORKFLOW.create({
        id: workflowId,
        params: {
          type: "reply.workflow",
          version: 1,
          event_id: crypto.randomUUID(),
          comment_id: id,
          organization_id: organizationId,
        },
      });
      try {
        await workflow.pause();
      } catch (error) {
        if ((await workflow.status()).status !== "complete") throw error;
      }
      return Response.json({ prepared: true, workflowId });
    }
    const object = await store.read(key);
    if (!object || (await new Response(object.body).text()) !== key) {
      throw new Error("Object storage did not survive restart");
    }
    const stored = await state.consume(key);
    if (stored?.organization_id !== organizationId || (await state.consume(key)) !== null)
      throw new Error("OAuth state recovery or single-use consumption failed");
    const workflow = await env.REPLY_WORKFLOW.get(workflowId);
    const before = await workflow.status();
    if (!["paused", "complete"].includes(before.status))
      throw new Error(`Workflow recovery failed: ${before.status}`);
    if (before.status === "paused") await workflow.resume();
    const deadline = Date.now() + 60000;
    let after;
    do {
      after = await workflow.status();
      if (after.status === "complete") break;
      if (["errored", "terminated"].includes(after.status))
        throw new Error(`Workflow failed: ${after.status}`);
      await setTimeout(250);
    } while (Date.now() < deadline);
    if (after.status !== "complete") throw new Error("Workflow did not resume to completion");
    await store.delete(key);
    return Response.json({ storage: "recovered", oauth: "single-use", workflow: "complete" });
  },
};
