import { expect, test } from "bun:test";

import { parseStageName } from "./stages";
import {
  assetsBucketName,
  assetsCorsRules,
  assetsLifecycleRules,
  defaultStorageConfig,
  retainsAssetsBucket,
  validateStorageConfig,
} from "./storage";

test("assets bucket matches the established CORS and lifecycle contract", () => {
  expect(assetsCorsRules(defaultStorageConfig)).toEqual([
    {
      id: "direct-browser-upload",
      allowedMethods: ["GET", "PUT"],
      allowedOrigins: ["https://staging.meltiply.com"],
      allowedHeaders: [
        "content-type",
        "content-length",
        "x-amz-checksum-sha256",
        "x-amz-date",
        "x-amz-content-sha256",
        "x-amz-security-token",
      ],
      exposeHeaders: ["etag", "x-amz-request-id"],
      maxAgeSeconds: 3600,
    },
  ]);
  expect(assetsLifecycleRules(defaultStorageConfig)).toEqual([
    {
      id: "abort-incomplete-multipart",
      enabled: true,
      prefix: "",
      abortMultipartUploadsTransition: { condition: { type: "Age", maxAge: 86400 } },
    },
    {
      id: "expire-staging-objects",
      enabled: true,
      prefix: "staging/",
      deleteObjectsTransition: { condition: { type: "Age", maxAge: 604800 } },
    },
  ]);
});

test("assets bucket names use protected environment names and scoped ephemeral stages", () => {
  expect(assetsBucketName(parseStageName("staging"))).toBe("meltiply-assets-staging");
  expect(assetsBucketName(parseStageName("production"))).toBe("meltiply-assets-production");
  expect(assetsBucketName(parseStageName("dev_openbot"))).toBe("meltiply-assets-dev_openbot");
  expect(assetsBucketName(parseStageName("pr-217"))).toBe("meltiply-assets-pr-217");
  expect(assetsBucketName(parseStageName("dev_openbot"), "override-dev_openbot")).toBe(
    "override-dev_openbot",
  );
  expect(() => assetsBucketName(parseStageName("dev_openbot"), "override-dev")).toThrowError(
    /must end with/,
  );
});

test("assets bucket retention is limited to protected stages", () => {
  expect(retainsAssetsBucket(parseStageName("staging"))).toBe(true);
  expect(retainsAssetsBucket(parseStageName("production"))).toBe(true);
  expect(retainsAssetsBucket(parseStageName("dev_openbot"))).toBe(false);
  expect(retainsAssetsBucket(parseStageName("pr-217"))).toBe(false);
});

test("storage config validation rejects non-HTTPS origins and unsafe lifecycle ages", () => {
  for (const config of [
    { ...defaultStorageConfig, appUrl: "http://staging.meltiply.com" },
    { ...defaultStorageConfig, appUrl: "https://staging.meltiply.com/path" },
    { ...defaultStorageConfig, allowedOrigins: ["https://*"] },
    { ...defaultStorageConfig, multipartAbortAfterSeconds: 0 },
    { ...defaultStorageConfig, stagingObjectRetentionSeconds: Number.POSITIVE_INFINITY },
  ]) {
    expect(() => validateStorageConfig(config)).toThrowError(TypeError);
  }
});
