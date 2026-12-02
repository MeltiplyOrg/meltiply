import assert from "node:assert/strict";
import test from "node:test";
import { crash } from "./crash.mjs";

function fakeCompose(runningReports) {
  const calls = [];
  const compose = (command) => {
    calls.push(command);
    return Buffer.from(command === "ps" ? (runningReports.shift() ?? "") : "");
  };
  return { calls, compose };
}

test("crash returns only after Compose stops reporting the killed containers", async () => {
  const { calls, compose } = fakeCompose(["abc\n", "abc\n", ""]);
  await crash(compose, ["runtime"], { pause: async () => {} });
  assert.deepEqual(calls, ["kill", "ps", "ps", "ps"]);
});

test("crash fails when the containers never stop", async () => {
  const { compose } = fakeCompose(["abc", "abc"]);
  await assert.rejects(
    crash(compose, ["runtime"], { attempts: 2, pause: async () => {} }),
    /still running after SIGKILL: runtime/u,
  );
});
