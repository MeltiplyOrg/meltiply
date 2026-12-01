import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const SELFHOST_R2_S3_PATH_PREFIX = "/selfhost/r2/s3";
export const MINIFLARE_R2_S3_PATH_PREFIX = "/cdn-cgi/local/r2/s3";

const unescapedUriCharactersPattern = /[!'()*]/g;
const whitespacePattern = /\s+/g;
const amzDatePattern = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/;
const maxSkewMs = 15 * 60 * 1_000;
const maxPresignSeconds = 7 * 24 * 60 * 60;
const presignAuthKeys = new Set([
  "X-Amz-Algorithm",
  "X-Amz-Credential",
  "X-Amz-Date",
  "X-Amz-Expires",
  "X-Amz-Security-Token",
  "X-Amz-Signature",
  "X-Amz-SignedHeaders",
]);

function encodeRfc3986(value) {
  return encodeURIComponent(value).replace(
    unescapedUriCharactersPattern,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

function hmacBytes(key, value) {
  return createHmac("sha256", key).update(value).digest();
}

function hmacHex(key, value) {
  return createHmac("sha256", key).update(value).digest("hex");
}

function deriveSigningKey(secretAccessKey, date, region, service) {
  const dateKey = hmacBytes(`AWS4${secretAccessKey}`, date);
  const regionKey = hmacBytes(dateKey, region);
  const serviceKey = hmacBytes(regionKey, service);
  return hmacBytes(serviceKey, "aws4_request");
}

function asciiCompare(left, right) {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const difference = left.charCodeAt(index) - right.charCodeAt(index);
    if (difference !== 0) return difference;
  }
  return left.length - right.length;
}

function canonicalQueryFromEntries(entries) {
  return entries
    .map(([name, value]) => [encodeRfc3986(name), encodeRfc3986(value)])
    .sort(
      ([leftName, leftValue], [rightName, rightValue]) =>
        asciiCompare(leftName, rightName) || asciiCompare(leftValue, rightValue),
    )
    .map(([name, value]) => `${name}=${value}`)
    .join("&");
}

function parseAmzDate(value) {
  const match = amzDatePattern.exec(value);
  if (!match) return undefined;
  const [, year, month, day, hour, minute, second] = match;
  const parsed = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`);
  if (!Number.isFinite(parsed)) return undefined;
  return { date: `${year}${month}${day}`, millis: parsed };
}

function safeHexEqual(left, right) {
  if (!/^[0-9a-f]{64}$/i.test(left) || !/^[0-9a-f]{64}$/i.test(right)) return false;
  return timingSafeEqual(
    Buffer.from(left.toLowerCase(), "hex"),
    Buffer.from(right.toLowerCase(), "hex"),
  );
}

function normalizeHeaderValue(value) {
  return value.trim().replace(whitespacePattern, " ");
}

function canonicalHeaderBlock(headers, signedHeaderNames) {
  const uniqueNames = [...new Set(signedHeaderNames)].sort(asciiCompare);
  let canonical = "";
  for (const name of uniqueNames) {
    const value = headers.get(name);
    if (value === null) return undefined;
    canonical += `${name}:${normalizeHeaderValue(value)}\n`;
  }
  return { canonical, signedHeaders: uniqueNames.join(";") };
}

function parseCredentialScope(credential, expectedAccessKeyId, expectedDate) {
  const parts = credential.split("/");
  if (parts.length !== 5) return undefined;
  const [accessKeyId, date, region, service, terminator] = parts;
  if (
    accessKeyId !== expectedAccessKeyId ||
    date !== expectedDate ||
    !region ||
    service !== "s3" ||
    terminator !== "aws4_request"
  ) {
    return undefined;
  }
  return { region, scope: `${date}/${region}/s3/aws4_request` };
}

function computeSigV4({
  headers,
  method,
  pathname,
  payloadHash,
  queryEntries,
  region,
  secretAccessKey,
  amzDate,
  date,
  signedHeaderNames,
}) {
  const headerBlock = canonicalHeaderBlock(headers, signedHeaderNames);
  if (!headerBlock) return undefined;
  const canonicalRequest = [
    method,
    pathname,
    canonicalQueryFromEntries(queryEntries),
    headerBlock.canonical,
    headerBlock.signedHeaders,
    payloadHash,
  ].join("\n");
  const scope = `${date}/${region}/s3/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
  return hmacHex(deriveSigningKey(secretAccessKey, date, region, "s3"), stringToSign);
}

function parseAuthorizationHeader(headerValue) {
  if (!headerValue.startsWith("AWS4-HMAC-SHA256 ")) return undefined;
  const fields = new Map();
  for (const part of headerValue.slice("AWS4-HMAC-SHA256 ".length).split(",")) {
    const separator = part.indexOf("=");
    if (separator === -1) return undefined;
    fields.set(part.slice(0, separator).trim(), part.slice(separator + 1).trim());
  }
  const credential = fields.get("Credential");
  const signedHeaders = fields.get("SignedHeaders");
  const signature = fields.get("Signature");
  if (!credential || !signedHeaders || !signature) return undefined;
  return {
    credential,
    signature,
    signedHeaders: signedHeaders.split(";").map((name) => name.trim().toLowerCase()),
  };
}

function verifyIncomingS3Request({ method, url, headers, accessKeyId, secretAccessKey, nowMs }) {
  if (method === "OPTIONS") return { ok: true, payloadHash: "UNSIGNED-PAYLOAD" };
  const authorization = headers.get("authorization");
  if (authorization !== null) {
    const parsed = parseAuthorizationHeader(authorization);
    const amzDate = headers.get("x-amz-date");
    const payloadHash = headers.get("x-amz-content-sha256");
    if (!parsed || !amzDate || !payloadHash) return { ok: false, status: 403 };
    const dateInfo = parseAmzDate(amzDate);
    if (!dateInfo || Math.abs(nowMs - dateInfo.millis) > maxSkewMs)
      return { ok: false, status: 403 };
    const scopeInfo = parseCredentialScope(parsed.credential, accessKeyId, dateInfo.date);
    if (!scopeInfo) return { ok: false, status: 403 };
    const expected = computeSigV4({
      amzDate,
      date: dateInfo.date,
      headers,
      method,
      pathname: url.pathname,
      payloadHash,
      queryEntries: [...url.searchParams.entries()],
      region: scopeInfo.region,
      secretAccessKey,
      signedHeaderNames: parsed.signedHeaders,
    });
    if (!expected || !safeHexEqual(expected, parsed.signature)) return { ok: false, status: 403 };
    return { ok: true, payloadHash };
  }

  const algorithm = url.searchParams.get("X-Amz-Algorithm");
  const credential = url.searchParams.get("X-Amz-Credential");
  const amzDate = url.searchParams.get("X-Amz-Date");
  const expiresRaw = url.searchParams.get("X-Amz-Expires");
  const signedHeadersRaw = url.searchParams.get("X-Amz-SignedHeaders");
  const signature = url.searchParams.get("X-Amz-Signature");
  if (!algorithm || !credential || !amzDate || !expiresRaw || !signedHeadersRaw || !signature) {
    return { ok: false, status: 403 };
  }
  if (algorithm !== "AWS4-HMAC-SHA256") return { ok: false, status: 403 };
  if (!/^\d+$/.test(expiresRaw)) return { ok: false, status: 403 };
  const expiresSeconds = Number(expiresRaw);
  if (
    !Number.isSafeInteger(expiresSeconds) ||
    expiresSeconds < 1 ||
    expiresSeconds > maxPresignSeconds
  ) {
    return { ok: false, status: 403 };
  }
  const dateInfo = parseAmzDate(amzDate);
  if (!dateInfo) return { ok: false, status: 403 };
  if (nowMs < dateInfo.millis - maxSkewMs || nowMs > dateInfo.millis + expiresSeconds * 1_000) {
    return { ok: false, status: 403 };
  }
  const scopeInfo = parseCredentialScope(credential, accessKeyId, dateInfo.date);
  if (!scopeInfo) return { ok: false, status: 403 };
  const queryEntries = [...url.searchParams.entries()].filter(
    ([name]) => name !== "X-Amz-Signature",
  );
  const signedHeaderNames = signedHeadersRaw
    .split(";")
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
  if (!signedHeaderNames.includes("host")) return { ok: false, status: 403 };
  const expected = computeSigV4({
    amzDate,
    date: dateInfo.date,
    headers,
    method,
    pathname: url.pathname,
    payloadHash: "UNSIGNED-PAYLOAD",
    queryEntries,
    region: scopeInfo.region,
    secretAccessKey,
    signedHeaderNames,
  });
  if (!expected || !safeHexEqual(expected, signature)) return { ok: false, status: 403 };
  return { ok: true, payloadHash: "UNSIGNED-PAYLOAD" };
}

function formatAmzDate(nowMs) {
  const iso = new Date(nowMs).toISOString().replace(/[:-]|\.\d{3}/g, "");
  return { amzDate: iso, date: iso.slice(0, 8) };
}

export function rewriteAndSignR2S3Request({
  method,
  url,
  headers,
  accessKeyId,
  secretAccessKey,
  proxySecret,
  nowMs = Date.now(),
}) {
  if (!url.pathname.startsWith(`${SELFHOST_R2_S3_PATH_PREFIX}/`)) {
    return { ok: false, status: 404 };
  }
  const verified = verifyIncomingS3Request({
    accessKeyId,
    headers,
    method,
    nowMs,
    secretAccessKey,
    url,
  });
  if (!verified.ok) return verified;

  const targetUrl = new URL(url.href);
  targetUrl.pathname = `${MINIFLARE_R2_S3_PATH_PREFIX}${url.pathname.slice(SELFHOST_R2_S3_PATH_PREFIX.length)}`;
  for (const key of presignAuthKeys) {
    targetUrl.searchParams.delete(key);
  }

  const forwardedHeaders = new Headers(headers);
  forwardedHeaders.set("MF-Proxy-Shared-Secret", proxySecret);
  if (method !== "OPTIONS") {
    const { amzDate, date } = formatAmzDate(nowMs);
    const payloadHash = verified.payloadHash;
    forwardedHeaders.set("host", targetUrl.host);
    forwardedHeaders.set("x-amz-date", amzDate);
    forwardedHeaders.set("x-amz-content-sha256", payloadHash);
    const signature = computeSigV4({
      amzDate,
      date,
      headers: forwardedHeaders,
      method,
      pathname: targetUrl.pathname,
      payloadHash,
      queryEntries: [...targetUrl.searchParams.entries()],
      region: "auto",
      secretAccessKey,
      signedHeaderNames: ["host", "x-amz-content-sha256", "x-amz-date"],
    });
    if (!signature) return { ok: false, status: 500 };
    forwardedHeaders.set(
      "authorization",
      `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${date}/auto/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=${signature}`,
    );
  }
  return { ok: true, url: targetUrl, headers: forwardedHeaders };
}
