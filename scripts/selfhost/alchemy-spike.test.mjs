import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";

const postgresImage = "postgres:18.7-alpine";
const docker = (args, options = {}) => execFileSync("docker", args, { stdio: "pipe", ...options });

function probeTcp(port) {
  return new Promise((resolveProbe) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      resolveProbe(true);
    });
    socket.once("error", () => {
      socket.destroy();
      resolveProbe(false);
    });
  });
}

function waitForHealthyContainer(container) {
  return new Promise((resolveReady, rejectReady) => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
    const events = spawn(
      "docker",
      [
        "events",
        "--filter",
        `container=${container}`,
        "--filter",
        "event=health_status",
        "--format",
        "{{.Action}}",
      ],
      { stdio: ["ignore", "pipe", "pipe"], signal },
    );
    let settled = false;
    let buffer = "";
    const finish = (callback) => {
      if (settled) return;
      settled = true;
      controller.abort();
      callback();
    };
    const inspectStatus = () =>
      String(docker(["inspect", "--format", "{{.State.Health.Status}}", container])).trim();

    events.stdout.on("data", (chunk) => {
      buffer += String(chunk);
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const action = line.trim();
        if (action === "health_status: healthy") {
          finish(() => resolveReady());
          return;
        }
        if (action === "health_status: unhealthy") {
          finish(() =>
            rejectReady(new Error(`PostgreSQL container ${container} became unhealthy`)),
          );
          return;
        }
      }
    });
    events.once("error", (error) => {
      finish(() => rejectReady(error));
    });
    events.once("close", () => {
      finish(() =>
        rejectReady(new Error(`PostgreSQL container ${container} did not become healthy in time`)),
      );
    });

    if (inspectStatus() === "healthy") {
      finish(() => resolveReady());
    }
  });
}

async function waitForPostgres(container, port) {
  await waitForHealthyContainer(container);
  if (!(await probeTcp(port))) {
    throw new Error(`PostgreSQL container ${container} is not reachable on 127.0.0.1:${port}`);
  }
}

function mappedPort(container) {
  const output = String(docker(["port", container, "5432/tcp"])).trim();
  const match = output.match(/:(\d+)\s*$/m);
  if (!match) throw new Error(`Could not resolve mapped port for ${container}: ${output}`);
  return Number(match[1]);
}

test("Alchemy async and Effect-native bundles run on self-hosted Miniflare 5", async (ctx) => {
  if (spawnSync("docker", ["version"], { stdio: "ignore" }).status !== 0) {
    ctx.skip("Docker is required for the Postgres/Hyperdrive probe");
    return;
  }
  const container = `meltiply-alchemy-spike-pg-${process.pid}-${randomUUID().slice(0, 8)}`;
  const password = randomBytes(16).toString("hex");
  const dataDirectory = mkdtempSync(resolve(tmpdir(), "meltiply-alchemy-spike-"));
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    delete process.env.SPIKE_POSTGRES_URL;
    spawnSync("docker", ["rm", "-f", container], { stdio: "ignore" });
    rmSync(dataDirectory, { recursive: true, force: true });
  };
  const onSignal = (signal) => {
    cleanup();
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    docker([
      "run",
      "-d",
      "--name",
      container,
      "--health-cmd",
      "pg_isready -h 127.0.0.1 -p 5432 -U postgres",
      "--health-interval",
      "250ms",
      "--health-timeout",
      "2s",
      "--health-retries",
      "120",
      "-e",
      `POSTGRES_PASSWORD=${password}`,
      "-p",
      "127.0.0.1:0:5432",
      postgresImage,
    ]);
    const port = mappedPort(container);
    await waitForPostgres(container, port);

    process.env.SPIKE_POSTGRES_URL = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`;
    const { runSpike } = await import("./alchemy-spike/run.mjs");
    const result = await runSpike({ dataDirectory });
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
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    cleanup();
  }
});
