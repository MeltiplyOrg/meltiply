import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { parseEnv } from "node:util";

const scriptPath = resolve(import.meta.dirname, "setup.sh");
const wizardPath = resolve(import.meta.dirname, "wizard.sh");

test("configure.mjs --ci fills every variable Compose requires", async () => {
  const dir = await mkdtemp(join(tmpdir(), "meltiply-configure-"));
  try {
    const envFile = join(dir, ".env.selfhost");
    const run = spawnSync(
      process.execPath,
      [resolve(import.meta.dirname, "configure.mjs"), "--ci"],
      {
        encoding: "utf8",
        env: { ...process.env, SELFHOST_ENV_FILE: envFile },
      },
    );
    assert.equal(run.status, 0, run.stderr);
    const values = parseEnv(await readFile(envFile, "utf8"));
    const compose = await readFile(
      resolve(import.meta.dirname, "../../compose.selfhost.yml"),
      "utf8",
    );
    const required = [...compose.matchAll(/\$\{(?<name>\w+):\?/gu)].map(
      (match) => match.groups.name,
    );
    assert.ok(required.length > 0);
    assert.deepEqual(
      required.filter((name) => !values[name]),
      [],
    );
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

test("setup.sh passes bash syntax check and prints usage cleanly", () => {
  const syntax = spawnSync("bash", ["-n", scriptPath], { encoding: "utf8" });
  assert.equal(syntax.status, 0, syntax.stderr);

  const help = spawnSync("bash", [scriptPath, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--env-file/);
  assert.match(help.stdout, /--skip-docker/);
  assert.match(help.stdout, /--skip-providers/);
});

test("setup.sh generates .env.selfhost secrets and removes token file on confirmation", async () => {
  const dir = await mkdtemp(join(tmpdir(), "meltiply-setup-"));
  try {
    const envFile = join(dir, ".env.selfhost");
    const tokenFile = join(dir, ".env.cf");
    const composeFile = join(dir, "compose.selfhost.yml");
    await writeFile(composeFile, "services: {}\n");
    await writeFile(tokenFile, "CLOUDFLARE_API_TOKEN=dummy-cf-token-value\n", { mode: 0o600 });

    const run = spawnSync(
      "bash",
      [
        scriptPath,
        "--env-file",
        envFile,
        "--token-file",
        tokenFile,
        "--compose-file",
        composeFile,
        "--skip-docker",
        "--skip-providers",
      ],
      {
        encoding: "utf8",
        input: "n\ny\n",
      },
    );
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
    const saved = await readFile(envFile, "utf8");
    assert.match(saved, /BETTER_AUTH_SECRET=/);
    assert.match(saved, /AUTH_SETUP_SECRET=/);
    assert.doesNotMatch(run.stdout, /dummy-cf-token-value/);
    await assert.rejects(() => readFile(tokenFile, "utf8"), { code: "ENOENT" });
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

test("wizard.sh --skip-tunnel skips prompting Step 1 when APP_URL and tunnel token exist", async () => {
  const dir = await mkdtemp(join(tmpdir(), "meltiply-wizard-skip-"));
  try {
    const envFile = join(dir, ".env.selfhost");
    await writeFile(
      envFile,
      [
        "APP_URL=https://app.example.com",
        "CLOUDFLARED_TUNNEL_TOKEN=existing-tunnel-secret-value",
        "",
      ].join("\n"),
    );
    await chmod(envFile, 0o600);
    const answers = ["n", "n", "n", "n", "n", "n", "n", "y"].join("\n") + "\n";
    const result = spawnSync("bash", [wizardPath, "--env-file", envFile, "--skip-tunnel"], {
      encoding: "utf8",
      input: answers,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Step 1\/8: Public Base URL & Cloudflare Tunnel \(Configured\)/);
    assert.doesNotMatch(result.stdout, /existing-tunnel-secret-value/);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});
