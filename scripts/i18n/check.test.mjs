import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));
const temporaryRoots = [];

function fixture({ en, es, glossary, namespace = "ui.json" }) {
  const root = mkdtempSync(join(tmpdir(), "meltiply-i18n-check-"));
  temporaryRoots.push(root);
  const files = {
    "glossary.json": JSON.stringify(
      glossary ?? {
        version: 1,
        style: {},
        keepVerbatim: {},
        preferredTranslations: {},
        intentionallyIdentical: [],
      },
    ),
    [`en/${namespace}`]: JSON.stringify(en),
    [`es/${namespace}`]: JSON.stringify(es),
  };
  for (const [path, content] of Object.entries(files)) {
    const destination = join(root, path);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, content);
  }
  return root;
}

function runCheck(root) {
  const checkout = mkdtempSync(join(tmpdir(), "meltiply-i18n-checkout-"));
  temporaryRoots.push(checkout);
  const scripts = join(checkout, "scripts", "i18n");
  mkdirSync(scripts, { recursive: true });
  for (const name of ["check.mjs", "glossary.mjs", "shipi18n.mjs"]) {
    copyFileSync(fileURLToPath(new URL(name, import.meta.url)), join(scripts, name));
  }
  symlinkSync(join(repositoryRoot, "node_modules"), join(checkout, "node_modules"), "dir");
  writeFileSync(
    join(scripts, "locks.json"),
    JSON.stringify({
      version: 1,
      locked: {
        "es::ui::Hello": { sourceHash: "0".repeat(16), translationHash: "1".repeat(16) },
      },
    }),
  );
  return spawnSync(process.execPath, [join(scripts, "check.mjs"), root], {
    cwd: checkout,
    encoding: "utf8",
  });
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { force: true, recursive: true });
  }
});

test("passes on a clean, fully translated locale tree", () => {
  const root = fixture({
    en: { Hello: "Hello", Welcome: "Welcome" },
    es: { Hello: "Hola", Welcome: "Bienvenido" },
  });

  const result = runCheck(root);

  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /coverage 100\.0%/u);
});

test("fails when a target drops a source placeholder", () => {
  const root = fixture({
    en: { "Hello {name}": "Hello {name}" },
    es: { "Hello {name}": "Hola" },
  });

  const result = runCheck(root);

  assert.equal(result.status, 1);
  assert.match(result.stdout + result.stderr, /placeholder|\{name\}/u);
});

test("fails when a target invents a placeholder", () => {
  const root = fixture({
    en: { Hello: "Hello" },
    es: { Hello: "Hola {name}" },
  });

  const result = runCheck(root);

  assert.equal(result.status, 1);
  assert.match(result.stdout + result.stderr, /unexpected|\{name\}/u);
});

test("fails when a source key is missing from the target", () => {
  const root = fixture({
    en: { Hello: "Hello", Welcome: "Welcome" },
    es: { Hello: "Hola" },
  });

  const result = runCheck(root);

  assert.equal(result.status, 1);
  assert.match(result.stdout + result.stderr, /missing-key|missing in es/u);
});

test("allows intentionally identical values declared in the glossary", () => {
  const root = fixture({
    en: { "ID: {id}": "ID: {id}" },
    es: { "ID: {id}": "ID: {id}" },
    glossary: {
      version: 1,
      style: {},
      keepVerbatim: { "ID: {id}": "Identifier label" },
      preferredTranslations: {},
      intentionallyIdentical: [],
    },
  });

  const result = runCheck(root);

  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("passes on ICU plural and select pilot catalogs", () => {
  const root = fixture({
    namespace: "pilot.json",
    en: {
      "bulk.selected": "{count, plural, one {# selected} other {# selected}}",
      "posts.result":
        "{outcome, select, single {Post deleted} partial {Deleted {succeeded} of {total, plural, one {# post} other {# posts}}} other {Deleted {count, plural, one {# post} other {# posts}}}}",
    },
    es: {
      "bulk.selected": "{count, plural, one {# seleccionado} other {# seleccionados}}",
      "posts.result":
        "{outcome, select, single {Publicación eliminada} partial {Se eliminaron {succeeded} de {total, plural, one {# publicación} other {# publicaciones}}} other {Se eliminaron {count, plural, one {# publicación} other {# publicaciones}}}}",
    },
  });

  const result = runCheck(root);

  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /coverage 100\.0%/u);
});

test("fails when an ICU translation drops a nested placeholder", () => {
  const root = fixture({
    namespace: "pilot.json",
    en: {
      "posts.result":
        "{outcome, select, partial {Deleted {succeeded} of {total, plural, one {# post} other {# posts}}} other {Deleted {count, plural, one {# post} other {# posts}}}}",
    },
    es: {
      "posts.result":
        "{outcome, select, partial {Se eliminaron de {total, plural, one {# publicación} other {# publicaciones}}} other {Se eliminaron {count, plural, one {# publicación} other {# publicaciones}}}}",
    },
  });

  const result = runCheck(root);

  assert.equal(result.status, 1);
  assert.match(result.stdout + result.stderr, /placeholder|\{succeeded\}/u);
});

test("rejects a glossary term the ignore-key list cannot represent", () => {
  const root = fixture({
    en: { Hello: "Hello" },
    es: { Hello: "Hola" },
    glossary: {
      version: 1,
      style: {},
      keepVerbatim: { "Hello, world": "Contains a comma" },
      preferredTranslations: {},
      intentionallyIdentical: [],
    },
  });

  const result = runCheck(root);

  assert.equal(result.status, 2);
  assert.match(result.stderr, /must not contain a comma/u);
});
