import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import test from "node:test";

const container = "meltiply-alchemy-spike-postgres-test";
const postgresUrl = "postgres://postgres:postgres@127.0.0.1:55433/postgres";

const docker = (args, options = {}) => execFileSync("docker", args, { stdio: "pipe", ...options });

function waitForPostgres() {
  return new Promise((resolve, reject) => {
    const logs = spawn("docker", ["logs", "--follow", container], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let ready = false;
    const onData = (chunk) => {
      output += String(chunk);
      if (!ready && output.includes("database system is ready to accept connections")) {
        ready = true;
        logs.kill();
        resolve();
      }
    };
    logs.stdout.on("data", onData);
    logs.stderr.on("data", onData);
    logs.on("error", reject);
    logs.on("exit", (code) => {
      if (!ready) reject(new Error(`PostgreSQL logs exited before readiness: ${code}`));
    });
  });
}

test("Alchemy async and Effect-native bundles run on self-hosted Miniflare 5", async (ctx) => {
  if (spawnSync("docker", ["version"], { stdio: "ignore" }).status !== 0) {
    ctx.skip("Docker is required for the Postgres/Hyperdrive probe");
    return;
  }
  spawnSync("docker", ["rm", "-f", container], { stdio: "ignore" });
  try {
    docker([
      "run",
      "-d",
      "--name",
      container,
      "-e",
      "POSTGRES_PASSWORD=postgres",
      "-p",
      "55433:5432",
      "postgres:18-alpine",
    ]);
    await waitForPostgres();

    process.env.SPIKE_POSTGRES_URL = postgresUrl;
    const { runSpike } = await import("./alchemy-spike/run.mjs");
    const result = await runSpike();
    assert.equal(result.miniflare, "5.20261129.0-beta");
    assert.deepEqual(result.compatibility, { date: "2026-11-29", flags: ["nodejs_compat"] });
    assert.equal(result.results.length, 2);
    for (const worker of result.results) {
      assert.equal(worker.status, 200, `${worker.label} HTTP status`);
      assert.equal(worker.body.r2.status, "pass", `${worker.label} R2`);
      assert.equal(worker.body.queue.status, "pass", `${worker.label} queue`);
      assert.equal(worker.body.durableObject.rpc.status, "pass", `${worker.label} Durable Object`);
      assert.equal(worker.body.workflow.status, "pass", `${worker.label} Workflow`);
      assert.equal(worker.body.hyperdrive.status, "pass", `${worker.label} Hyperdrive`);
      assert.equal(worker.body.hyperdrive.probe, 1, `${worker.label} Hyperdrive query`);
    }
    assert.equal(result.results[0].body.form, "async");
    assert.equal(result.results[1].body.form, "effect");
  } finally {
    delete process.env.SPIKE_POSTGRES_URL;
    spawnSync("docker", ["rm", "-f", container], { stdio: "ignore" });
  }
});
