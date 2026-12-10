#!/usr/bin/env node
// Cold-start timing for the local API stack.
//
// Each round records one "cold" first hit (after an optional idle wait or
// an operator-driven stack restart between invocations) followed by warm
// hits on the same process, then reports medians and ranges. This is the
// harness the attribution audit named for finding 9 (worker bundle parse
// plus database pool reconnect after idle); it deliberately does not
// restart the stack itself, because only the operator knows whether the
// next sample should be isolate-idle cold or process cold.
//
// Usage:
//   node scripts/cloudflare-local/k6/cold-start.mjs
//   MELTIPLY_COLD_ROUNDS=1 node scripts/cloudflare-local/k6/cold-start.mjs  # one sample per stack restart
//
// Environment:
//   BASE_URL                    API origin (default http://127.0.0.1:8787)
//   MELTIPLY_COLD_PATH          Path to hit (default /api/v1/health)
//   MELTIPLY_COLD_EXPECT_STATUS Expected status (default 200)
//   MELTIPLY_COLD_ROUNDS        Cold samples to take (default 5)
//   MELTIPLY_COLD_IDLE_SECONDS  Idle wait before each cold hit (default 0)
//   MELTIPLY_COLD_WARM_HITS     Warm hits after each cold hit (default 3)

const baseUrl = (process.env.BASE_URL || "http://127.0.0.1:8787").replace(/\/$/, "");
const pathName = process.env.MELTIPLY_COLD_PATH || "/api/v1/health";
const expectedStatus = Number(process.env.MELTIPLY_COLD_EXPECT_STATUS || "200");
const rounds = positiveInt(process.env.MELTIPLY_COLD_ROUNDS, 5);
const idleSeconds = nonNegativeInt(process.env.MELTIPLY_COLD_IDLE_SECONDS, 0);
const warmHits = positiveInt(process.env.MELTIPLY_COLD_WARM_HITS, 3);
const url = `${baseUrl}${pathName.startsWith("/") ? pathName : `/${pathName}`}`;

function positiveInt(value, fallback) {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function nonNegativeInt(value, fallback) {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

const sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

async function timedHit() {
  const started = performance.now();
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    await response.arrayBuffer();
    return {
      ms: performance.now() - started,
      ok: response.status === expectedStatus,
      status: response.status,
    };
  } catch (cause) {
    return {
      error: cause instanceof Error ? cause.message : String(cause),
      ms: performance.now() - started,
      ok: false,
      status: null,
    };
  }
}

function summarize(samples) {
  const values = samples.map((sample) => sample.ms).sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  const median =
    values.length % 2 === 0 ? ((values[middle - 1] ?? 0) + (values[middle] ?? 0)) / 2 : values[middle];
  return {
    count: values.length,
    errors: samples.filter((sample) => !sample.ok).length,
    maxMs: values.at(-1) ?? null,
    medianMs: median ?? null,
    minMs: values[0] ?? null,
  };
}

const coldSamples = [];
const warmSamples = [];

for (let round = 0; round < rounds; round += 1) {
  if (idleSeconds > 0) await sleep(idleSeconds * 1000);
  coldSamples.push(await timedHit());
  for (let hit = 0; hit < warmHits; hit += 1) {
    warmSamples.push(await timedHit());
  }
}

const summary = {
  cold: summarize(coldSamples),
  idleSecondsPerRound: idleSeconds,
  path: pathName,
  rounds,
  target: baseUrl,
  warm: summarize(warmSamples),
};

console.log(JSON.stringify({ meltiply_cold_start_summary: summary }, null, 2));

const failed = [...coldSamples, ...warmSamples].some((sample) => !sample.ok);
if (failed) {
  console.error(`cold-start hits failed against ${url} (expected status ${expectedStatus})`);
  process.exitCode = 1;
}
