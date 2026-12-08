import { expect, test } from "bun:test";

import { PERMISSION_GROUPS } from "@alchemy.run/cloudflare/ApiToken";

import {
  deploymentPermissionGroupIds,
  releaseTokenPolicies,
  validateReleaseCredentialsConfig,
  zonePermissionGroupIds,
} from "./credentials";

const accountId = "0".repeat(32);
const zoneId = "1".repeat(32);

test("release token policies are account-scoped and contain no token-minting permission", () => {
  const policies = releaseTokenPolicies(accountId, zoneId);
  expect(policies).toHaveLength(2);
  expect(policies[0]?.resources).toEqual({ [`com.cloudflare.api.account.${accountId}`]: "*" });
  expect(policies[1]?.resources).toEqual({
    [`com.cloudflare.api.account.${accountId}`]: {
      [`com.cloudflare.api.account.zone.${zoneId}`]: "*",
    },
  });
  const permissionIds = policies.flatMap((policy) =>
    policy.permissionGroups.map((group) => group.id),
  );
  expect(new Set(permissionIds).size).toBe(permissionIds.length);
  expect(permissionIds).toContain("e086da7e2179491d91ee5f35b3ca210a");
  expect(permissionIds).toContain("1e13c5124ca64b72b1969a67e8829049");
  expect(permissionIds).not.toContain("0de3b0f9b45f49a2b6f9c444f6e4a34c");
});

test("every hard-coded token permission matches the catalog scope for its policy", () => {
  const catalog = new Map(PERMISSION_GROUPS.map((group) => [group.id, group]));
  for (const id of deploymentPermissionGroupIds) {
    expect(catalog.get(id)?.scopes).toContain("com.cloudflare.api.account");
  }
  for (const id of zonePermissionGroupIds) {
    expect(catalog.get(id)?.scopes).toContain("com.cloudflare.api.account.zone");
  }
  expect(catalog.get("28f4b596e7d643029c524985477ae49a")?.name).toBe("Workers Routes Write");
  expect(zonePermissionGroupIds).toContain("28f4b596e7d643029c524985477ae49a");
  expect(deploymentPermissionGroupIds).not.toContain("28f4b596e7d643029c524985477ae49a");
});

test("zone policies are omitted when the shared zone is not managed", () => {
  expect(releaseTokenPolicies(accountId)).toHaveLength(1);
});

test("credentials config rejects malformed account, repository, environment, and expiry values", () => {
  const valid = { accountId, owner: "MeltiplyOrg", repository: "meltiply" };
  expect(validateReleaseCredentialsConfig(valid)).toBe(valid);
  expect(() => validateReleaseCredentialsConfig({ ...valid, accountId: "bad" })).toThrow(
    "accountId",
  );
  expect(() => validateReleaseCredentialsConfig({ ...valid, owner: "bad_owner" })).toThrow(
    "GitHub owner",
  );
  expect(() =>
    validateReleaseCredentialsConfig({
      ...valid,
      environments: ["production", "preview" as "production"],
    }),
  ).toThrow("staging or production");
  expect(() => validateReleaseCredentialsConfig({ ...valid, expiresOn: "tomorrow" })).toThrow(
    "ISO timestamp",
  );
});
