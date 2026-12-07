import { DurableObject, WorkflowEntrypoint } from "cloudflare:workers";
import { runHttpProbe, writeMarker } from "./probe-shared.js";

export class SpikeDurableObject extends DurableObject {
  async put(value) {
    await this.ctx.storage.put("value", value);
    return value;
  }

  async get() {
    return this.ctx.storage.get("value");
  }
}

export class SpikeWorkflow extends WorkflowEntrypoint {
  async run(event, step) {
    return step.do("write workflow marker", async () => {
      await writeMarker(this.env, "workflow", event.payload.value);
      return event.payload.value;
    });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== "/probe") return new Response(null, { status: 404 });
    return Response.json(await runHttpProbe(env, "async"));
  },
  async queue(batch, env) {
    for (const message of batch.messages) {
      await writeMarker(env, "queue", message.body.value);
      message.ack();
    }
  },
};
