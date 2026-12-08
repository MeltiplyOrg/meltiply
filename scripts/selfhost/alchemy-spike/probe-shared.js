import { Pool } from "pg";

const delay = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export async function writeMarker(env, key, value) {
  await env.SPIKE_R2.put(`spike/${key}`, value);
}

export async function readMarker(env, key) {
  const object = await env.SPIKE_R2.get(`spike/${key}`);
  return object ? object.text() : undefined;
}

export async function waitForMarker(env, key, expected, timeoutMs = 4000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const actual = await readMarker(env, key);
    if (actual === expected) return actual;
    await delay(50);
  }
  return undefined;
}

export async function hyperdriveProbe(env) {
  if (!env.DB_SYSTEM?.connectionString) return { status: "missing-binding" };
  const pool = new Pool({
    connectionString: env.DB_SYSTEM.connectionString,
    connectionTimeoutMillis: 1200,
    max: 1,
  });
  try {
    const result = await Promise.race([
      pool.query("select 1 as probe"),
      delay(2500).then(() => {
        throw new Error("hyperdrive query timed out");
      }),
    ]);
    return { status: "pass", probe: result.rows[0]?.probe };
  } catch (error) {
    return { status: "fail", error: error instanceof Error ? error.message : String(error) };
  } finally {
    await pool.end().catch(() => {});
  }
}

export async function runHttpProbe(env, form) {
  const nonce = crypto.randomUUID();
  const r2Value = `${form}:r2:${nonce}`;
  await env.SPIKE_R2.put("spike/direct", r2Value);
  const r2Object = await env.SPIKE_R2.get("spike/direct");
  const r2 = { status: (await r2Object?.text()) === r2Value ? "pass" : "fail" };

  const durableObjectValue = `${form}:durable-object:${nonce}`;
  const durableObject = env.SPIKE_DO.getByName("spike");
  await durableObject.put(durableObjectValue);
  const durableObjectResult = {
    status: (await durableObject.get()) === durableObjectValue ? "pass" : "fail",
  };

  const queueValue = `${form}:queue:${nonce}`;
  await env.SPIKE_QUEUE.send({ value: queueValue });
  const queue = { status: (await waitForMarker(env, "queue", queueValue)) ? "pass" : "fail" };

  let workflow = { status: "missing-binding" };
  if (env.SPIKE_WORKFLOW) {
    const workflowValue = `${form}:workflow:${nonce}`;
    try {
      const instance = await env.SPIKE_WORKFLOW.create({
        id: `spike-${nonce}`,
        params: { value: workflowValue },
      });
      workflow = {
        status: (await waitForMarker(env, "workflow", workflowValue)) ? "pass" : "fail",
        instanceId: instance.id,
      };
    } catch (error) {
      workflow = { status: "error", error: error instanceof Error ? error.message : String(error) };
    }
  }

  return {
    form,
    r2,
    queue,
    durableObject: { rpc: durableObjectResult },
    workflow,
    hyperdrive: await hyperdriveProbe(env),
  };
}
