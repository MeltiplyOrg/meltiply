import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseEnv } from "node:util";

const previous = process.env.SELFHOST_UPGRADE_FROM;
assert.ok(previous, "Set SELFHOST_UPGRADE_FROM to the released PostgreSQL 18 image tag");
const candidate = process.env.SELFHOST_IMAGE_TAG;
assert.ok(candidate, "Set SELFHOST_IMAGE_TAG to the candidate image tag");
const selfhost = parseEnv(readFileSync(".env.selfhost", "utf8"));
const directory = mkdtempSync(join(tmpdir(), "meltiply-postgres-18-"));
const override = join(directory, "postgres-18.yml");
writeFileSync(override, "services:\n  postgres:\n    image: postgres:18.6-alpine\n");
const seed = readFileSync("scripts/cloudflare-local/postgres/seed.sql");

const snapshotQuery = `
SELECT 'role', rolname, rolsuper, rolbypassrls, rolcanlogin, rolpassword
  FROM pg_authid WHERE rolname !~ '^pg_' ORDER BY 2;
SELECT 'rows', schemaname, tablename, query_to_xml(format(
  'SELECT count(*), md5(string_agg(t::text, chr(10) ORDER BY t::text)) FROM %I.%I t',
  schemaname, tablename), false, true, '')
  FROM pg_tables WHERE schemaname IN ('public', 'auth') ORDER BY 2, 3;
SELECT 'sequence', schemaname, sequencename, last_value FROM pg_sequences ORDER BY 2, 3;
SELECT 'relation', n.nspname, c.relname, c.relrowsecurity, c.relforcerowsecurity,
  (SELECT string_agg(a::text, ',' ORDER BY a::text) FROM unnest(c.relacl) a)
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname IN ('public', 'auth') ORDER BY 2, 3;
SELECT 'function', n.nspname, p.oid::regprocedure,
  (SELECT string_agg(a::text, ',' ORDER BY a::text) FROM unnest(p.proacl) a)
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname IN ('public', 'auth') ORDER BY 2, p.oid::regprocedure::text;
SELECT 'policy', schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
  FROM pg_policies ORDER BY 2, 3, 4;
`;

function connect(options) {
  const base = ["compose", ...options, "-p", `meltiply-pg-upgrade-${randomUUID()}`];
  const docker = (args, { input, tag = candidate } = {}) =>
    execFileSync("docker", args, {
      env: { ...process.env, SELFHOST_IMAGE_TAG: tag },
      encoding: "utf8",
      input,
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
    });
  const compose = (args, settings) => docker([...base, ...args], settings);
  const previousCompose = (args, settings) => docker([...base, "-f", override, ...args], settings);
  const psql = (args, settings) =>
    compose(
      ["exec", "-T", "postgres", "psql", "-U", "postgres", "-d", "meltiply", "-XtAq", ...args],
      settings,
    );
  const snapshot = () => psql(["-v", "ON_ERROR_STOP=1"], { input: snapshotQuery });
  const login = (role, password, query) =>
    compose([
      "exec",
      "-T",
      "-e",
      `PGPASSWORD=${password}`,
      "postgres",
      "psql",
      "-h",
      "postgres",
      "-U",
      role,
      "-d",
      "meltiply",
      "-XtAqc",
      query,
    ]).trim();
  const version = () => Number(psql(["-c", "SHOW server_version_num"]).trim());
  const upgrade = () =>
    execFileSync("sh", ["scripts/selfhost/upgrade-postgres.sh", ...base.slice(1)], {
      env: { ...process.env, SELFHOST_IMAGE_TAG: candidate },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    });
  return {
    docker,
    compose,
    previousCompose,
    psql,
    snapshot,
    login,
    version,
    upgrade,
  };
}

async function verifyUpgrade({ options, passwords, install, afterwards }) {
  const { docker, compose, previousCompose, psql, snapshot, login, version, upgrade } =
    connect(options);
  const assertRoles = () => {
    for (const [role, password] of Object.entries(passwords)) {
      assert.equal(login(role, password, "SELECT current_user"), role);
      assert.throws(() => login(role, `not-${password}`, "SELECT 1"), /authentication failed/u);
    }
    const count = "SELECT count(*) FROM posts";
    assert.ok(Number(login("meltiply_system", passwords.meltiply_system, count)) > 0);
    assert.equal(login("meltiply_rls", passwords.meltiply_rls, count), "0");
  };

  try {
    await install({ compose: previousCompose, docker, psql });
    assert.equal(Math.floor(version() / 10_000), 18);
    assertRoles();
    const before = snapshot();
    previousCompose(["stop"]);

    assert.throws(() => compose(["up", "-d", "--wait", "--wait-timeout", "30", "postgres"]));
    assert.match(
      compose(["logs", "--no-color", "postgres"]),
      /there appears to be PostgreSQL data/u,
    );
    assert.match(upgrade(), /PostgreSQL 19 is ready/u);
    compose(["up", "-d", "--wait", "postgres"]);
    assert.equal(Math.floor(version() / 10_000), 19);
    assert.equal(snapshot(), before);
    assertRoles();
    assert.match(upgrade(), /nothing to do/u);

    compose(["stop"]);
    previousCompose(["up", "-d", "--wait", "postgres"]);
    assert.equal(Math.floor(version() / 10_000), 18);
    assert.equal(snapshot(), before);
    previousCompose(["stop"]);

    compose(["up", "-d", "--wait", "postgres"]);
    afterwards(compose);
  } catch (error) {
    console.error(compose(["logs", "--no-color", "--tail", "100", "postgres"]));
    throw error;
  } finally {
    compose(["down", "--volumes", "--remove-orphans"]);
  }
}

const released = {
  options: ["--env-file", ".env.selfhost", "-f", "compose.selfhost.yml"],
  passwords: {
    postgres: selfhost.SELFHOST_DB_PASSWORD,
    meltiply_system: selfhost.SELFHOST_DB_SYSTEM_PASSWORD,
    meltiply_rls: selfhost.SELFHOST_DB_AUTHENTICATED_PASSWORD,
  },
  async install({ compose, docker, psql }) {
    const prefix = process.env.SELFHOST_IMAGE_PREFIX ?? "ghcr.io/meltiplyorg/meltiply";
    docker(["pull", "--quiet", `${prefix}-database:${previous}`]);
    compose(["up", "-d", "--wait", "postgres"]);
    compose(["run", "--rm", "migrate"], { tag: previous });
    psql(["-v", "ON_ERROR_STOP=1"], { input: seed });
  },
  afterwards(compose) {
    compose(["run", "--rm", "migrate"]);
  },
};

const development = {
  options: ["--project-directory", ".", "-f", "scripts/cloudflare-local/compose.yml"],
  passwords: {
    postgres: "meltiply-admin-local",
    meltiply_system: "meltiply-system-local",
    meltiply_rls: "meltiply-authenticated-local",
  },
  async install({ compose }) {
    compose(["up", "-d", "--wait", "postgres"]);
    const initialized = 'test -f "$PGDATA/.meltiply-init-complete" && pg_isready -h postgres';
    for (let attempt = 0; ; attempt += 1) {
      try {
        compose(["exec", "-T", "postgres", "sh", "-c", initialized]);
        return;
      } catch (error) {
        if (attempt >= 90) {
          throw error;
        }
        await sleep(1000);
      }
    }
  },
  afterwards(compose) {
    compose(["exec", "-T", "postgres", "sh", "-c", 'test -f "$PGDATA/.meltiply-init-complete"']);
    compose(["exec", "-T", "postgres", "/local/migrate.sh"]);
  },
};

try {
  await verifyUpgrade(released);
  console.log("PostgreSQL 18 to 19 upgrade verified: released self-host installation");
  await verifyUpgrade(development);
  console.log("PostgreSQL 18 to 19 upgrade verified: local development volume");
} finally {
  rmSync(directory, { recursive: true, force: true });
}
