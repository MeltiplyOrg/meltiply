import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { test } from "node:test";

const root = resolve(import.meta.dirname, "../..");
const script = resolve(root, "scripts/ci/github-routing.mjs");
const mapping = readFileSync(resolve(root, "scripts/ci/github-paths.json"));

function fixture(t) {
  const dir = mkdtempSync(resolve(tmpdir(), "meltiply-routing-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "master");
  git("config", "user.name", "Routing fixture");
  git("config", "user.email", "fixture@example.invalid");
  mkdirSync(resolve(dir, "scripts/ci"), { recursive: true });
  writeFileSync(resolve(dir, "scripts/ci/github-paths.json"), mapping);
  git("add", ".");
  git("commit", "-qm", "initial");
  const initial = git("rev-parse", "HEAD");
  git("update-ref", "refs/remotes/origin/master", initial);
  return {
    dir,
    git,
    initial,
    commit(path) {
      mkdirSync(resolve(dir, path, ".."), { recursive: true });
      writeFileSync(
        resolve(dir, path),
        path === "scripts/ci/github-paths.json" ? `${mapping}\n` : "fixture\n",
      );
      git("add", ".");
      git("commit", "-qm", "change");
      return git("rev-parse", "HEAD");
    },
    route(event, name = "push") {
      const eventPath = resolve(dir, "event.json");
      const output = resolve(dir, "output");
      writeFileSync(eventPath, JSON.stringify(event));
      writeFileSync(output, "");
      execFileSync(process.execPath, [script], {
        cwd: dir,
        env: {
          ...process.env,
          GITHUB_EVENT_NAME: name,
          GITHUB_EVENT_PATH: eventPath,
          GITHUB_OUTPUT: output,
        },
      });
      return readFileSync(output, "utf8");
    },
  };
}

function push(before) {
  return { before, ref: "refs/heads/master", repository: { default_branch: "master" } };
}

test("default-branch pushes select only lanes with affected inputs", (t) => {
  const repo = fixture(t);
  let before = repo.initial;
  for (const [path, expected] of [
    ["docs/example.md", "frontend=false\ncloudflare=false\nselfhost=false\n"],
    [".github/PULL_REQUEST_TEMPLATE.md", "frontend=false\ncloudflare=false\nselfhost=false\n"],
    ["frontend/app/example.ts", "frontend=true\ncloudflare=false\nselfhost=true\n"],
    ["frontend/public/src/example.astro", "frontend=true\ncloudflare=false\nselfhost=false\n"],
    ["frontend/public/package.json", "frontend=true\ncloudflare=false\nselfhost=true\n"],
    ["frontend/app/vite.config.ts", "frontend=true\ncloudflare=true\nselfhost=true\n"],
    ["frontend/app/public/_headers", "frontend=true\ncloudflare=true\nselfhost=true\n"],
    ["frontend/public/astro.config.mjs", "frontend=true\ncloudflare=true\nselfhost=false\n"],
    ["frontend/shared/loopback-url.ts", "frontend=true\ncloudflare=true\nselfhost=true\n"],
    ["workers/api/example.ts", "frontend=false\ncloudflare=true\nselfhost=true\n"],
    ["alchemy.run.ts", "frontend=false\ncloudflare=true\nselfhost=true\n"],
    ["alchemy.dev.run.ts", "frontend=false\ncloudflare=true\nselfhost=false\n"],
    ["infra/alchemy/stack.ts", "frontend=false\ncloudflare=true\nselfhost=true\n"],
    [
      "packages/database/migrations/example.sql",
      "frontend=false\ncloudflare=true\nselfhost=true\n",
    ],
    ["bun.lock", "frontend=true\ncloudflare=true\nselfhost=true\n"],
    ["scripts/cloudflare-local/compose.yml", "frontend=false\ncloudflare=true\nselfhost=false\n"],
    ["compose.selfhost.yml", "frontend=false\ncloudflare=true\nselfhost=true\n"],
    [".dockerignore", "frontend=false\ncloudflare=false\nselfhost=true\n"],
    ["LICENSE.md", "frontend=false\ncloudflare=false\nselfhost=true\n"],
    [".github/workflows/example.yml", "frontend=true\ncloudflare=true\nselfhost=false\n"],
    [".github/workflows/selfhost-ci.yml", "frontend=true\ncloudflare=true\nselfhost=true\n"],
    [".github/dependabot.yml", "frontend=false\ncloudflare=false\nselfhost=false\n"],
    [".github/renovate.json", "frontend=false\ncloudflare=false\nselfhost=false\n"],
    ["scripts/ci/github-routing.mjs", "frontend=true\ncloudflare=true\nselfhost=true\n"],
    ["scripts/ci/github-paths.json", "frontend=true\ncloudflare=true\nselfhost=true\n"],
  ]) {
    const head = repo.commit(path);
    assert.equal(repo.route(push(before)), expected, path);
    before = head;
  }
});

test("feature pushes and PRs retain all changes since their merge base", (t) => {
  const repo = fixture(t);
  repo.git("switch", "-qc", "feature");
  repo.commit("frontend/app/example.ts");
  const previous = repo.git("rev-parse", "HEAD");
  const head = repo.commit("docs/example.md");
  assert.equal(
    repo.route({ ...push(previous), ref: "refs/heads/feature" }),
    "frontend=true\ncloudflare=false\nselfhost=true\n",
  );
  assert.equal(
    repo.route(
      { pull_request: { base: { sha: repo.initial }, head: { sha: head } } },
      "pull_request",
    ),
    "frontend=true\ncloudflare=false\nselfhost=true\n",
  );
});

test("documentation-only PRs keep application and image lanes skipped", (t) => {
  const repo = fixture(t);
  repo.git("switch", "-qc", "docs-only");
  repo.commit("docs/example.md");
  const head = repo.commit(".github/PULL_REQUEST_TEMPLATE.md");
  assert.equal(
    repo.route(
      { pull_request: { base: { sha: repo.initial }, head: { sha: head } } },
      "pull_request",
    ),
    "frontend=false\ncloudflare=false\nselfhost=false\n",
  );
});

test("skill-only PRs skip every lane, so the always-run baseline job rejects them", (t) => {
  const guard = "lint/vendored-skills.test.mjs";
  const workflow = readFileSync(resolve(root, ".github/workflows/ci.yml"), "utf8");
  const baseline = workflow.match(/^ {2}baseline:\n(?:(?: {4}.*)?\n)+/mu)?.[0] ?? "";
  assert.doesNotMatch(baseline, /^ {4}(?:if|needs):/mu);
  assert.match(
    baseline,
    /^ {6}- name: Reject vendored agent skills\n {8}run: node --test lint\/vendored-skills\.test\.mjs\n {6}- /mu,
  );
  for (const path of [".agents/skills/pr/SKILL.md", ".claude/skills"]) {
    const repo = fixture(t);
    mkdirSync(resolve(repo.dir, "lint"));
    copyFileSync(resolve(root, guard), resolve(repo.dir, guard));
    repo.git("add", ".");
    repo.git("commit", "-qm", "guard");
    const base = repo.git("rev-parse", "HEAD");
    const runGuard = () =>
      spawnSync(process.execPath, [guard], {
        cwd: repo.dir,
        encoding: "utf8",
        env: { ...process.env, NODE_TEST_CONTEXT: undefined },
      });
    assert.equal(runGuard().status, 0, path);
    const head = repo.commit(path);
    assert.equal(
      repo.route({ pull_request: { base: { sha: base }, head: { sha: head } } }, "pull_request"),
      "frontend=false\ncloudflare=false\nselfhost=false\n",
      path,
    );
    const rejected = runGuard();
    assert.equal(rejected.status, 1, path);
    assert.match(rejected.stdout, /Install generic skills/u, path);
  }
});

test("renames out of a lane and deletions still schedule that lane", (t) => {
  const repo = fixture(t);
  const before = repo.commit("frontend/app/example.ts");
  repo.git("mv", "frontend/app/example.ts", "example.txt");
  repo.git("commit", "-qm", "move");
  assert.equal(repo.route(push(before)), "frontend=true\ncloudflare=false\nselfhost=true\n");
  const next = repo.commit("workers/api/example.ts");
  repo.git("rm", "workers/api/example.ts");
  repo.git("commit", "-qm", "delete");
  assert.equal(repo.route(push(next)), "frontend=false\ncloudflare=true\nselfhost=true\n");
});

test("initial pushes, missing ancestry, and manual runs fail closed to every lane", (t) => {
  const repo = fixture(t);
  for (const before of ["0".repeat(40), "f".repeat(40)]) {
    assert.equal(repo.route(push(before)), "frontend=true\ncloudflare=true\nselfhost=true\n");
  }
  assert.equal(
    repo.route({}, "workflow_dispatch"),
    "frontend=true\ncloudflare=true\nselfhost=true\n",
  );
});
