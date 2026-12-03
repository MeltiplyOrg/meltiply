import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const released = "5.20261006.0-alpha";
const candidate = "5.20261129.0-beta";
const stable = "4.20260730.0";
const root = mkdtempSync(join(tmpdir(), "mf-spike-"));
for (const version of [released, candidate, stable])
  execFileSync(
    "npm",
    ["install", "--prefix", join(root, version), "--no-audit", "--no-fund", "miniflare@" + version],
    { stdio: "inherit" },
  );
const probe = resolve(import.meta.dirname, "probe.mjs");
const summary = (line) => {
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + "\n");
};
function run(version, phase, data, date) {
  let output;
  try {
    output = execFileSync("node", [probe, join(root, version), phase, data, date], {
      encoding: "utf8",
      timeout: 600000,
      stdio: ["ignore", "pipe", "inherit"],
    });
  } catch (error) {
    output = (error.stdout ?? "") + JSON.stringify({ check: "process", ok: false, detail: String(error.message).slice(0, 300) });
  }
  for (const line of output.split("\n").filter((entry) => entry.startsWith('{"check"'))) {
    const { check, ok, detail } = JSON.parse(line);
    summary("| " + phase + " " + version + " @" + date + " | " + check + " | " + (ok ? "pass" : "FAIL") + " | `" + JSON.stringify(detail).replaceAll("|", "/") + "` |");
  }
}
summary("## " + process.arch);
for (const [writer, reader, date] of [
  [released, stable, "2026-07-18"],
  [candidate, stable, "2026-07-18"],
  [released, candidate, "2026-11-29"],
  [candidate, released, "2026-10-06"],
  [stable, candidate, "2026-11-29"],
]) {
  summary("\n### written by " + writer + ", read by " + reader + "\n\n| step | check | result | detail |\n| --- | --- | --- | --- |");
  const written = join(root, "data-" + writer + "-" + reader);
  run(writer, "write", written, writer === stable ? "2026-07-18" : writer === released ? "2026-10-06" : "2026-11-29");
  const copy = written + "-read";
  cpSync(written, copy, { recursive: true });
  run(reader, "read", copy, date);
}
summary("\n### stable runtime with the current Worker compatibility date\n\n| step | check | result | detail |\n| --- | --- | --- | --- |");
run(stable, "start", join(root, "date"), "2026-11-29");
