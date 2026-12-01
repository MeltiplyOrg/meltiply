import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const wizardScript = resolve(repositoryRoot, "scripts/selfhost/wizard.sh");

function runWizard(args, input, cwd) {
  return spawnSync("bash", [wizardScript, ...args], {
    cwd,
    encoding: "utf8",
    input,
  });
}

function parseEnv(content) {
  const entries = {};
  for (const rawLine of content.split(/\r?\n/)) {
    if (!rawLine || rawLine.startsWith("#") || !rawLine.includes("=")) continue;
    const eq = rawLine.indexOf("=");
    entries[rawLine.slice(0, eq)] = rawLine.slice(eq + 1);
  }
  return entries;
}

test("wizard prints usage on --help and rejects unknown flags", () => {
  const helpResult = runWizard(["--help"], "", repositoryRoot);
  assert.equal(helpResult.status, 0);
  assert.match(helpResult.stdout, /usage:/);

  const badResult = runWizard(["--nope"], "", repositoryRoot);
  assert.equal(badResult.status, 2);
  assert.match(badResult.stderr, /unknown option: --nope/);
});

test("wizard bootstraps, masks secrets to last 4 chars, prints links, and saves 0600 env", () => {
  const workDir = mkdtempSync(join(tmpdir(), "meltiply-wizard-new-"));
  try {
    const envPath = join(workDir, ".env.selfhost");
    const tunnelToken = "meltiply-dummy-secret-not-real-cf77";
    const smtpUrl = "smtps://mailer:meltiply-dummy-secret-not-real-$&/91a2@mail.example.com:465";
    const fbId = "meltiply-dummy-secret-not-real-fbid";
    const fbSecret = "meltiply-dummy-secret-not-real-fb99";
    const shortSecret = "abcd";
    const ttKey = "meltiply-dummy-secret-not-real-tt01";
    const ttSecret = "meltiply-dummy-secret-not-real-tt02";
    const ytId = "meltiply-dummy-secret-not-real-yt03";
    const ytSecret = "meltiply-dummy-secret-not-real-yt04";
    const s3Key = "meltiply-dummy-secret-not-real-s3k1";
    const s3Secret = "meltiply-dummy-secret-not-real-s3s2";

    const answers =
      [
        "y",
        "",
        "https://app.example.com/",
        "https://app.example.com",
        "",
        tunnelToken,
        "y",
        "no-reply@example.com",
        smtpUrl,
        "y",
        "y",
        fbId,
        fbSecret,
        "y",
        "y",
        "meltiply-dummy-secret-not-real-ig01",
        shortSecret,
        "y",
        "n",
        "n",
        "y",
        ttKey,
        ttSecret,
        "",
        "n",
        "y",
        ytId,
        ytSecret,
        "y",
        "y",
        "https://s3.example.com",
        "meltiply-media",
        "us-east-1",
        "y",
        s3Key,
        s3Secret,
        "y",
      ].join("\n") + "\n";

    const result = runWizard(["--env-file", envPath], answers, workDir);
    assert.equal(result.status, 0, result.stderr);

    assert.match(result.stdout, /APP_URL cannot be empty/);
    assert.match(result.stdout, /CLOUDFLARED_TUNNEL_TOKEN is required/);
    assert.match(result.stdout, /https:\/\/one\.dash\.cloudflare\.com\//);
    assert.match(result.stdout, /https:\/\/developers\.facebook\.com\/apps\//);
    assert.match(result.stdout, /https:\/\/developers\.tiktok\.com\//);
    assert.match(
      result.stdout,
      /https:\/\/developers\.tiktok\.com\/doc\/content-sharing-guidelines/,
    );
    assert.match(result.stdout, /https:\/\/console\.cloud\.google\.com\//);
    assert.match(result.stdout, /https:\/\/console\.cloud\.google\.com\/apis\/credentials/);
    assert.match(
      result.stdout,
      /https:\/\/app\.example\.com\/api\/v1\/platforms\/facebook\/callback/,
    );
    assert.match(
      result.stdout,
      /https:\/\/app\.example\.com\/api\/v1\/platforms\/youtube\/callback/,
    );
    assert.match(result.stdout, /-f compose\.selfhost\.yml up -d --wait/);

    const fullSecrets = [
      tunnelToken,
      smtpUrl,
      fbId,
      fbSecret,
      shortSecret,
      ttKey,
      ttSecret,
      ytId,
      ytSecret,
      s3Key,
      s3Secret,
    ];
    for (const secret of fullSecrets) {
      assert.equal(result.stdout.includes(secret), false, `stdout leaked full secret: ${secret}`);
      assert.equal(result.stderr.includes(secret), false, `stderr leaked full secret: ${secret}`);
    }

    assert.match(result.stdout, /\*\*\*\*cf77/);
    assert.match(result.stdout, /\*\*\*\*fb99/);
    assert.match(result.stdout, /\*\*\*\*yt04/);
    assert.match(result.stdout, /\*\*\*\*s3s2/);
    assert.match(result.stdout, /INSTAGRAM_CLIENT_SECRET=\*\*\*\*$/m);

    const mode = statSync(envPath).mode & 0o777;
    assert.equal(mode, 0o600);

    const parsed = parseEnv(readFileSync(envPath, "utf8"));
    assert.equal(parsed.APP_URL, "https://app.example.com");
    assert.equal(parsed.CLOUDFLARED_TUNNEL_TOKEN, tunnelToken);
    assert.equal(parsed.MAIL_FROM_ADDRESS, "no-reply@example.com");
    assert.equal(parsed.SELFHOST_SMTP_URL, smtpUrl);
    assert.equal(parsed.SELFHOST_REQUIRE_EMAIL_VERIFICATION, "true");
    assert.equal(parsed.FACEBOOK_CLIENT_ID, fbId);
    assert.equal(parsed.FACEBOOK_CLIENT_SECRET, fbSecret);
    assert.equal(parsed.FACEBOOK_LIVE_ACCEPTED, "true");
    assert.equal(parsed.INSTAGRAM_CLIENT_SECRET, shortSecret);
    assert.equal(parsed.TIKTOK_LIVE_ACCEPTED, "false");
    assert.equal(parsed.YOUTUBE_SHORTS_CLIENT_ID, ytId);
    assert.equal(parsed.YOUTUBE_SHORTS_CLIENT_SECRET, ytSecret);
    assert.equal(parsed.OBJECT_STORAGE_PROVIDER, "s3");
    assert.equal(parsed.S3_ENDPOINT, "https://s3.example.com");
    assert.equal(parsed.S3_BUCKET, "meltiply-media");
    assert.equal(parsed.S3_FORCE_PATH_STYLE, "true");
    assert.equal(parsed.S3_ACCESS_KEY_ID, s3Key);
    assert.equal(parsed.S3_SECRET_ACCESS_KEY, s3Secret);
    assert.ok((parsed.BETTER_AUTH_SECRET ?? "").length >= 32);
    assert.ok((parsed.AUTH_SETUP_SECRET ?? "").length >= 32);
    assert.equal(result.stdout.includes(parsed.AUTH_SETUP_SECRET), false);
    assert.equal(result.stdout.includes(parsed.BETTER_AUTH_SECRET), false);
  } finally {
    rmSync(workDir, { force: true, recursive: true });
  }
});

test("wizard keeps existing values on Enter, clears on '-', preserves comments, and respects cancel", () => {
  const workDir = mkdtempSync(join(tmpdir(), "meltiply-wizard-edit-"));
  try {
    const envPath = join(workDir, ".env.selfhost");
    const initial = [
      "# custom header comment",
      "APP_URL=https://initial.example.com",
      "CLOUDFLARED_TUNNEL_TOKEN=meltiply-dummy-secret-not-real-tun8",
      "BETTER_AUTH_SECRET=meltiply-dummy-secret-not-real-auth1",
      "AUTH_SETUP_SECRET=meltiply-dummy-secret-not-real-setu2",
      "FACEBOOK_CLIENT_ID=meltiply-dummy-secret-not-real-keep1",
      "FACEBOOK_CLIENT_SECRET=meltiply-dummy-secret-not-real-drop9",
      "FACEBOOK_LIVE_ACCEPTED=true",
      "UNRELATED_FLAG=preserve-me",
      "",
    ].join("\n");
    writeFileSync(envPath, initial, { mode: 0o600 });
    chmodSync(envPath, 0o600);

    const cancelAnswers = ["", "", "n", "n", "n", "n", "n", "n", "n", "n"].join("\n") + "\n";
    const cancelResult = runWizard(["--env-file", envPath], cancelAnswers, workDir);
    assert.equal(cancelResult.status, 0, cancelResult.stderr);
    assert.equal(readFileSync(envPath, "utf8"), initial);

    const editAnswers =
      ["", "", "n", "y", "", "-", "n", "n", "n", "n", "n", "n", "y"].join("\n") + "\n";
    const editResult = runWizard(["--env-file", envPath], editAnswers, workDir);
    assert.equal(editResult.status, 0, editResult.stderr);
    assert.equal(editResult.stdout.includes("meltiply-dummy-secret-not-real-tun8"), false);
    assert.equal(editResult.stdout.includes("meltiply-dummy-secret-not-real-keep1"), false);
    assert.equal(editResult.stdout.includes("meltiply-dummy-secret-not-real-drop9"), false);
    assert.match(editResult.stdout, /\*\*\*\*tun8/);
    assert.match(editResult.stdout, /\*\*\*\*eep1/);

    const updated = readFileSync(envPath, "utf8");
    assert.match(updated, /^# custom header comment$/m);
    assert.match(updated, /^UNRELATED_FLAG=preserve-me$/m);
    const parsed = parseEnv(updated);
    assert.equal(parsed.CLOUDFLARED_TUNNEL_TOKEN, "meltiply-dummy-secret-not-real-tun8");
    assert.equal(parsed.FACEBOOK_CLIENT_ID, "meltiply-dummy-secret-not-real-keep1");
    assert.equal(parsed.FACEBOOK_CLIENT_SECRET, "");
    assert.equal(parsed.FACEBOOK_LIVE_ACCEPTED, "false");
    assert.equal(parsed.AUTH_SETUP_SECRET, "meltiply-dummy-secret-not-real-setu2");
  } finally {
    rmSync(workDir, { force: true, recursive: true });
  }
});
