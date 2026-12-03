import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const [packageRoot, phase, data, compatibilityDate] = process.argv.slice(2);
const require = createRequire(resolve(packageRoot, "entry.js"));
const { Miniflare, convertV4MiniflareOptions } = require("miniflare");
const { version } = JSON.parse(
  await readFile(resolve(packageRoot, "node_modules/miniflare/package.json"), "utf8"),
);
const script = `
import { DurableObject, WorkflowEntrypoint } from "cloudflare:workers";
export class Store extends DurableObject {
  async write(value) {
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS markers (v TEXT)");
    this.ctx.storage.sql.exec("INSERT INTO markers VALUES (?)", value);
    await this.ctx.storage.put("kv", value);
    await this.ctx.storage.setAlarm(Date.now() + 45000);
  }
  async alarm() { await this.ctx.storage.put("alarmed", true); }
  async read() {
    return {
      sql: this.ctx.storage.sql.exec("SELECT v FROM markers").toArray().map((row) => row.v),
      kv: await this.ctx.storage.get("kv"),
      alarmed: (await this.ctx.storage.get("alarmed")) === true,
    };
  }
}
export class Flow extends WorkflowEntrypoint {
  async run(event, step) {
    if (event.payload.mode === "retry")
      return step.do("retried", { retries: { limit: 5, delay: "30 seconds", backoff: "constant" } }, async () => {
        if (!(await this.env.BUCKET.head("allow"))) throw new Error("not yet");
        return "first-second";
      });
    const first = await step.do("first", async () => "first");
    if (event.payload.mode === "wait") await step.waitForEvent("go", { type: "go", timeout: "1 hour" });
    if (event.payload.mode === "sleep") await step.sleep("nap", "45 seconds");
    return step.do("second", async () => first + "-second");
  }
}
export default {
  async fetch(request, env) {
    const [operation, argument] = new URL(request.url).pathname.slice(1).split("/");
    const store = env.STORE.get(env.STORE.idFromName("marker"));
    const status = async (id) => (await (await env.FLOW.get(id)).status());
    if (operation === "write") {
      await store.write("marker");
      await env.BUCKET.put("object", "object-body", { httpMetadata: { contentType: "text/plain" }, customMetadata: { k: "v" } });
      const upload = await env.BUCKET.createMultipartUpload("multipart");
      const part = await upload.uploadPart(1, "part-body");
      await env.BUCKET.put("pending", JSON.stringify({ uploadId: upload.uploadId, part }));
      for (const mode of ["done", "pause", "wait", "sleep", "retry"]) {
        const instance = await env.FLOW.create({ id: mode, params: { mode: mode === "pause" ? "wait" : mode } });
        if (mode === "pause") await instance.pause();
      }
      for (let i = 0; i < 100 && (await status("done")).status !== "complete"; i++) await scheduler.wait(100);
      await scheduler.wait(2000);
      return Response.json({ done: (await status("done")).status, wait: (await status("wait")).status, pause: (await status("pause")).status });
    }
    if (operation === "do") return Response.json(await store.read());
    if (operation === "r2") {
      const object = await env.BUCKET.get("object");
      return Response.json({ body: await object?.text(), type: object?.httpMetadata?.contentType, meta: object?.customMetadata });
    }
    if (operation === "multipart") {
      const pending = await (await env.BUCKET.get("pending")).json();
      await env.BUCKET.resumeMultipartUpload("multipart", pending.uploadId).complete([pending.part]);
      return Response.json(await (await env.BUCKET.get("multipart")).text());
    }
    if (operation === "control") {
      await env.BUCKET.put("allow", "yes");
      await env.FLOW.create({ id: "control", params: { mode: "sleep" } });
      return Response.json(true);
    }
    if (operation === "nudge") {
      const instance = await env.FLOW.get(argument);
      await instance.pause();
      await scheduler.wait(1000);
      await instance.resume();
      return Response.json(true);
    }
    if (operation === "flow") {
      const instance = await env.FLOW.get(argument);
      if (argument === "pause") await instance.resume();
      if (argument === "wait" || argument === "pause") await instance.sendEvent({ type: "go", payload: {} });
      let current;
      for (let i = 0; i < 600; i++) {
        current = await instance.status();
        if (["complete", "errored", "terminated"].includes(current.status)) break;
        await scheduler.wait(100);
      }
      return Response.json({ status: current.status, output: current.output, error: current.error });
    }
    return new Response(null, { status: 404 });
  },
};
`;

const options = {
  modules: true,
  script,
  compatibilityDate,
  durableObjects: { STORE: { className: "Store", useSQLite: true } },
  r2Buckets: { BUCKET: { id: "meltiply-assets" } },
  workflows: { FLOW: { name: "meltiply-reply-selfhost", className: "Flow" } },
};
const report = (check, ok, detail) => console.log(JSON.stringify({ check, ok, detail }));
let runtime;
try {
  runtime = new Miniflare(
    version.startsWith("5.")
      ? convertV4MiniflareOptions({ ...options, resourcePersistencePath: data })
      : { ...options, defaultPersistRoot: data },
  );
  await runtime.ready;
  report("start", true, { version, compatibilityDate });
} catch (error) {
  report("start", false, String(error?.message ?? error).slice(0, 400));
  await runtime?.dispose().catch(() => {});
  process.exit(0);
}
const call = async (path) => {
  const response = await runtime.dispatchFetch("http://probe/" + path, {
    signal: AbortSignal.timeout(120000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(response.status + " " + text.slice(0, 300));
  return JSON.parse(text);
};
async function check(name, path, expected) {
  try {
    const actual = await call(path);
    report(name, expected(actual), actual);
  } catch (error) {
    report(name, false, String(error.message).slice(0, 300));
  }
}
if (phase === "write") {
  await check("write", "write", (a) => a.done === "complete");
} else if (phase === "read") {
  await call("control");
  await delay(50000);
  await check("durable-object", "do", (a) => a.kv === "marker" && a.sql.includes("marker"));
  await check("durable-object-alarm", "do", (a) => a.alarmed);
  await check("r2-object", "r2", (a) => a.body === "object-body" && a.type === "text/plain" && a.meta?.k === "v");
  await check("r2-pending-multipart", "multipart", (a) => a === "part-body");
  for (const id of ["control", "done", "pause", "wait", "sleep", "retry"])
    await check("workflow-" + id, "flow/" + id, (a) => a.status === "complete" && a.output === "first-second");
  for (const id of ["sleep", "retry"]) {
    await check("nudge-" + id, "nudge/" + id, Boolean);
    await check("workflow-" + id + "-after-pause-resume", "flow/" + id, (a) => a.status === "complete" && a.output === "first-second");
  }
}
await runtime.dispose();
