import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { test } from "node:test";

import {
  MINIFLARE_R2_S3_PATH_PREFIX,
  SELFHOST_R2_S3_PATH_PREFIX,
  rewriteAndSignR2S3Request,
} from "./r2-s3-proxy.mjs";

const accessKeyId = "meltiply-dummy-secret-not-real-key1";
const secretAccessKey = "meltiply-dummy-secret-not-real-secret-key-1234";
const proxySecret = "proxy-secret-value";

function encode(value) {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function signPresigned({ method, origin, pathname, query = {}, host, nowMs, contentType }) {
  const iso = new Date(nowMs).toISOString().replace(/[:-]|\.\d{3}/g, "");
  const date = iso.slice(0, 8);
  const scope = `${date}/auto/s3/aws4_request`;
  const headers = new Map([["host", host]]);
  if (contentType) headers.set("content-type", contentType);
  const sortedHeaders = [...headers].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const signedHeaders = sortedHeaders.map(([k]) => k).join(";");
  const canonicalHeaders = sortedHeaders.map(([k, v]) => `${k}:${v}\n`).join("");
  const params = new Map([
    ...Object.entries(query),
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${accessKeyId}/${scope}`],
    ["X-Amz-Date", iso],
    ["X-Amz-Expires", "900"],
    ["X-Amz-SignedHeaders", signedHeaders],
  ]);
  const canonicalQuery = (entries) =>
    entries
      .map(([k, v]) => [encode(k), encode(v)])
      .sort(([ak, av], [bk, bv]) => (ak < bk ? -1 : ak > bk ? 1 : av < bv ? -1 : av > bv ? 1 : 0))
      .map(([k, v]) => `${k}=${v}`)
      .join("&");
  const canonicalRequest = [
    method,
    pathname,
    canonicalQuery([...params]),
    canonicalHeaders,
    signedHeaders,
    "UNSIGNED-PAYLOAD",
  ].join("\n");
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    iso,
    scope,
    createHash("sha256").update(canonicalRequest).digest("hex"),
  ].join("\n");
  const dateKey = createHmac("sha256", `AWS4${secretAccessKey}`).update(date).digest();
  const regionKey = createHmac("sha256", dateKey).update("auto").digest();
  const serviceKey = createHmac("sha256", regionKey).update("s3").digest();
  const signingKey = createHmac("sha256", serviceKey).update("aws4_request").digest();
  const signature = createHmac("sha256", signingKey).update(stringToSign).digest("hex");
  params.set("X-Amz-Signature", signature);
  return new URL(`${origin}${pathname}?${canonicalQuery([...params])}`);
}

test("rewrites valid presigned PUT and GET requests to Miniflare internal path with signed Authorization", () => {
  const nowMs = Date.UTC(2026, 11, 1, 12, 0, 0);
  const url = signPresigned({
    contentType: "video/mp4",
    host: "dev.meltiply.com",
    method: "PUT",
    nowMs,
    origin: "https://dev.meltiply.com",
    pathname: `${SELFHOST_R2_S3_PATH_PREFIX}/meltiply-assets/staging/video.mp4`,
    query: { partNumber: "1", uploadId: "up-1" },
  });
  const result = rewriteAndSignR2S3Request({
    accessKeyId,
    headers: new Headers({ "content-type": "video/mp4", host: "dev.meltiply.com" }),
    method: "PUT",
    nowMs: nowMs + 10_000,
    proxySecret,
    secretAccessKey,
    url,
  });
  assert.equal(result.ok, true);
  assert.equal(
    result.url.pathname,
    `${MINIFLARE_R2_S3_PATH_PREFIX}/meltiply-assets/staging/video.mp4`,
  );
  assert.equal(result.url.searchParams.get("partNumber"), "1");
  assert.equal(result.url.searchParams.get("uploadId"), "up-1");
  assert.equal(result.url.searchParams.has("X-Amz-Signature"), false);
  assert.equal(result.headers.get("MF-Proxy-Shared-Secret"), proxySecret);
  assert.match(result.headers.get("authorization") ?? "", /^AWS4-HMAC-SHA256 Credential=/);
});

test("rejects tampered signature, expired presign, and wrong access key", () => {
  const nowMs = Date.UTC(2026, 11, 1, 12, 0, 0);
  const url = signPresigned({
    host: "dev.meltiply.com",
    method: "GET",
    nowMs,
    origin: "https://dev.meltiply.com",
    pathname: `${SELFHOST_R2_S3_PATH_PREFIX}/meltiply-assets/a/b.mp4`,
  });

  const tampered = new URL(url.href);
  tampered.pathname = `${SELFHOST_R2_S3_PATH_PREFIX}/meltiply-assets/a/other.mp4`;
  assert.deepEqual(
    rewriteAndSignR2S3Request({
      accessKeyId,
      headers: new Headers({ host: "dev.meltiply.com" }),
      method: "GET",
      nowMs,
      proxySecret,
      secretAccessKey,
      url: tampered,
    }),
    { ok: false, status: 403 },
  );

  assert.deepEqual(
    rewriteAndSignR2S3Request({
      accessKeyId,
      headers: new Headers({ host: "dev.meltiply.com" }),
      method: "GET",
      nowMs: nowMs + 901_000,
      proxySecret,
      secretAccessKey,
      url,
    }),
    { ok: false, status: 403 },
  );

  assert.deepEqual(
    rewriteAndSignR2S3Request({
      accessKeyId: "wrong-access-key",
      headers: new Headers({ host: "dev.meltiply.com" }),
      method: "GET",
      nowMs,
      proxySecret,
      secretAccessKey,
      url,
    }),
    { ok: false, status: 403 },
  );
});

test("allows OPTIONS preflight without SigV4 credentials", () => {
  const result = rewriteAndSignR2S3Request({
    accessKeyId,
    headers: new Headers({ host: "dev.meltiply.com" }),
    method: "OPTIONS",
    proxySecret,
    secretAccessKey,
    url: new URL(`https://dev.meltiply.com${SELFHOST_R2_S3_PATH_PREFIX}/meltiply-assets/k`),
  });
  assert.equal(result.ok, true);
  assert.equal(result.url.pathname, `${MINIFLARE_R2_S3_PATH_PREFIX}/meltiply-assets/k`);
  assert.equal(result.headers.get("MF-Proxy-Shared-Secret"), proxySecret);
});

test("supports loopback processor origin and preserves conditional write headers", () => {
  const nowMs = Date.UTC(2026, 11, 1, 12, 0, 0);
  const url = signPresigned({
    contentType: "video/mp4",
    host: "127.0.0.1:8080",
    method: "PUT",
    nowMs,
    origin: "http://127.0.0.1:8080",
    pathname: `${SELFHOST_R2_S3_PATH_PREFIX}/meltiply-assets/rendition.mp4`,
  });
  const result = rewriteAndSignR2S3Request({
    accessKeyId,
    headers: new Headers({
      "content-type": "video/mp4",
      host: "127.0.0.1:8080",
      "if-none-match": "*",
    }),
    method: "PUT",
    nowMs,
    proxySecret,
    secretAccessKey,
    url,
  });
  assert.equal(result.ok, true);
  assert.equal(result.url.origin, "http://127.0.0.1:8080");
  assert.equal(result.headers.get("if-none-match"), "*");
});
