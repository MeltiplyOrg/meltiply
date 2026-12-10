import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  classifyEnvironment,
  loadEnvironment,
  parseEnvFile,
  requiredSecrets,
  requiredVariables,
} from "./load-environment.mjs";

const completeFile = [
  "# staging values (names only in test output)",
  ...requiredVariables.map((name) => `${name}=variable-${name}`),
  ...requiredSecrets.map((name) => `${name}=secret-${name}`),
  "MELTIPLY_MANAGE_ZONE_SECURITY=false",
  "export EXTRA_TOKEN='quoted-value'",
].join("\n");

async function withEnvFile(content, run) {
  const dir = await mkdtemp(path.join(tmpdir(), "load-environment-"));
  const file = path.join(dir, ".env.staging.local");
  await writeFile(file, content, { mode: 0o600 });
  try {
    return await run(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("parseEnvFile handles comments, export prefixes, and quoted values without interpolation", () => {
  const values = parseEnvFile(
    "# comment\n\nA=one\nexport B=\"two $HOME\"\nC='three'\nD=plain # not a comment\n",
  );
  assert.deepEqual(
    [...values.entries()],
    [
      ["A", "one"],
      ["B", "two $HOME"],
      ["C", "three"],
      ["D", "plain # not a comment"],
    ],
  );
  assert.throws(() => parseEnvFile("NOT_A_PAIR\n"), /line 1 is not KEY=VALUE/);
});

test("classifyEnvironment reports missing required and unknown names only", () => {
  const values = parseEnvFile("CLOUDFLARE_ACCOUNT_ID=acc\nSOMETHING_ELSE=x\n");
  const classified = classifyEnvironment(values);
  assert.ok(classified.missingRequired.includes("MELTIPLY_APP_URL"));
  assert.ok(!classified.missingRequired.includes("CLOUDFLARE_ACCOUNT_ID"));
  assert.deepEqual(classified.unknown, ["SOMETHING_ELSE"]);
  assert.deepEqual(classified.variables, ["CLOUDFLARE_ACCOUNT_ID"]);
});

test("dry run validates without calling gh and prints no values", async () => {
  await withEnvFile(completeFile, async (file) => {
    const calls = [];
    const result = await loadEnvironment({
      dryRun: true,
      environment: "staging",
      file,
      runGh: (...args) => calls.push(args),
      warn: () => {},
    });
    assert.deepEqual(calls, []);
    assert.equal(result.dryRun, true);
    assert.ok(result.variableNames.includes("MELTIPLY_MANAGE_ZONE_SECURITY"));
    assert.ok(result.secretNames.includes("BETTER_AUTH_SECRET"));
    assert.ok(!JSON.stringify(result).includes("secret-BETTER_AUTH_SECRET"));
  });
});

test("load passes secrets on stdin (never argv) and variables with --body", async () => {
  await withEnvFile(completeFile, async (file) => {
    const calls = [];
    await loadEnvironment({
      environment: "staging",
      file,
      runGh: (args, options) => calls.push({ args, options }),
      warn: () => {},
    });
    const secretCalls = calls.filter((call) => call.args[0] === "secret");
    const variableCalls = calls.filter((call) => call.args[0] === "variable");
    assert.equal(secretCalls.length, requiredSecrets.length);
    assert.equal(variableCalls.length, requiredVariables.length + 1);
    for (const call of secretCalls) {
      assert.deepEqual(call.args.slice(0, 2), ["secret", "set"]);
      assert.ok(call.options.input.startsWith("secret-"));
      assert.ok(!call.args.some((arg) => arg.startsWith("secret-")));
    }
    for (const call of variableCalls) {
      const bodyIndex = call.args.indexOf("--body");
      assert.ok(bodyIndex > 0 && call.args[bodyIndex + 1]?.length > 0);
      assert.ok(call.args.some((arg) => arg.startsWith("variable-") || arg === "false"));
    }
  });
});

test("quoted whitespace-only required values count as missing", () => {
  const values = parseEnvFile('BETTER_AUTH_SECRET="   "\nCLOUDFLARE_ACCOUNT_ID=acc\n');
  const classified = classifyEnvironment(values);
  assert.ok(classified.missingRequired.includes("BETTER_AUTH_SECRET"));
  assert.ok(!classified.secrets.includes("BETTER_AUTH_SECRET"));
});

test("production load requires explicit confirmation and makes no gh calls without it", async () => {
  await withEnvFile(completeFile, async (file) => {
    const calls = [];
    await assert.rejects(
      loadEnvironment({
        environment: "production",
        file,
        runGh: (...args) => calls.push(args),
        warn: () => {},
      }),
      /production.*--confirm-production/i,
    );
    assert.deepEqual(calls, []);

    const confirmedCalls = [];
    await loadEnvironment({
      confirmProduction: true,
      environment: "production",
      file,
      runGh: (args, options) => confirmedCalls.push({ args, options }),
      warn: () => {},
    });
    assert.ok(confirmedCalls.length > 0);
    assert.ok(confirmedCalls.every((call) => call.args.includes("production")));
  });
});

test("load refuses CLOUDFLARE_API_TOKEN and missing required values by name only", async () => {
  await withEnvFile(`${completeFile}\nCLOUDFLARE_API_TOKEN=minted-value\n`, async (file) => {
    await assert.rejects(
      loadEnvironment({ environment: "staging", file, runGh: () => {}, warn: () => {} }),
      (error) => {
        assert.ok(error instanceof TypeError);
        assert.match(error.message, /CLOUDFLARE_API_TOKEN must not be loaded/);
        assert.doesNotMatch(error.message, /minted-value/);
        return true;
      },
    );
  });
  await withEnvFile("CLOUDFLARE_ACCOUNT_ID=acc\n", async (file) => {
    await assert.rejects(
      loadEnvironment({ environment: "staging", file, runGh: () => {}, warn: () => {} }),
      /missing required values: .*MELTIPLY_APP_URL/,
    );
  });
});
