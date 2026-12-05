import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const developmentHostPath = fileURLToPath(new URL("./development-host.mjs", import.meta.url));

test("uses only an explicitly configured network hostname", async () => {
  const { stdout } = await execFileAsync(process.execPath, [developmentHostPath], {
    env: { ...process.env, MELTIPLY_DEV_HOST: "workstation.example.test" },
  });
  assert.equal(stdout, "workstation.example.test");
});

test("rejects URL-shaped development hosts", async () => {
  await assert.rejects(
    execFileAsync(process.execPath, [developmentHostPath], {
      env: { ...process.env, MELTIPLY_DEV_HOST: "https://example.test/path" },
    }),
    /MELTIPLY_DEV_HOST must be a hostname, not a URL/,
  );
});
