import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

const previous = process.env.SELFHOST_UPGRADE_FROM;
assert.ok(previous, "Set SELFHOST_UPGRADE_FROM to the previous release image tag");
const candidate = process.env.SELFHOST_IMAGE_TAG;
assert.ok(candidate, "Set SELFHOST_IMAGE_TAG to the candidate image tag");
const composeArgs = [
  "compose",
  "--env-file",
  ".env.selfhost",
  "-f",
  "compose.selfhost.yml",
  "-f",
  "scripts/selfhost/compose.ci.yml",
  "--profile",
  "verification",
  "--project-name",
  `meltiply-upgrade-${randomUUID()}`,
];

function compose(tag, ...args) {
  return execFileSync("docker", [...composeArgs, ...args], {
    env: { ...process.env, SELFHOST_IMAGE_TAG: tag },
    maxBuffer: 8 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
  });
}
const start = (tag, ...args) =>
  compose(tag, "up", "-d", "--no-build", "--wait", "--wait-timeout", "240", ...args);
const probe = (tag, action, id) =>
  JSON.parse(
    compose(
      tag,
      "exec",
      "-T",
      "runtime",
      "node",
      "scripts/selfhost/admin.mjs",
      action,
      id,
      organizationId,
    ).toString(),
  );
const organizationId = randomUUID();
const recovered = {
  storage: "recovered",
  oauth: "single-use",
  queue: "recovered",
  workflow: "complete",
};

try {
  start(previous, "smtp-test", "runtime");
  compose(
    previous,
    "exec",
    "-T",
    "postgres",
    "psql",
    "-U",
    "postgres",
    "-d",
    "meltiply",
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    `INSERT INTO organizations (id, name, slug) VALUES ('${organizationId}', 'Upgrade check', '${organizationId}')`,
  );
  const upgraded = randomUUID();
  assert.equal(probe(previous, "probe-write", upgraded).prepared, true);
  start(candidate, "smtp-test", "runtime");
  assert.deepEqual(probe(candidate, "probe-read", upgraded), recovered);
  console.log(`Upgrade from ${previous} preserved storage, OAuth, queue, and workflow state`);

  const rolledBack = randomUUID();
  assert.equal(probe(candidate, "probe-write", rolledBack).prepared, true);
  start(previous, "--no-deps", "runtime");
  assert.deepEqual(probe(previous, "probe-read", rolledBack), recovered);
  console.log(`Rollback to ${previous} preserved storage, OAuth, queue, and workflow state`);
} catch (error) {
  console.error(compose(candidate, "logs", "--no-color", "--tail", "100", "runtime").toString());
  throw error;
} finally {
  compose(candidate, "down", "--volumes", "--remove-orphans");
}
