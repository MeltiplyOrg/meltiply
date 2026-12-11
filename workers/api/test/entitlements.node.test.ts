import { fakeTransactionClient } from "../test-support/fakes";
import { loadWorkspaceEntitlementOrDefault } from "@meltiply/database/entitlements";
import type { TableRow } from "@meltiply/database/typed-sql";
import {
  CLOUD_FREE_ENTITLEMENT_LIMITS,
  defaultWorkspaceEntitlementRecord,
  effectiveEntitlementLimits,
  type WorkspaceEntitlementRecord,
} from "@meltiply/domain";
import { Cause, Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { CoreApiError } from "../src/api-errors";
import {
  connectedAccountLimitError,
  dailyPublishLimitError,
  entitlementGateError,
  requireDailyPublishCapacityEffect,
  requireEntitlementAccessEffect,
  secondsUntilUtcMidnight,
  storageLimitError,
} from "../src/entitlements";

type EntitlementRow = TableRow<"workspace_entitlements">;

function record(overrides: Partial<WorkspaceEntitlementRecord> = {}): WorkspaceEntitlementRecord {
  return { ...defaultWorkspaceEntitlementRecord(), ...overrides };
}

function row(overrides: Partial<EntitlementRow> = {}): EntitlementRow {
  return {
    created_at: new Date("2026-01-01T00:00:00Z"),
    max_connected_accounts: 2,
    max_daily_publishes: 10,
    max_storage_bytes: "268435456",
    org_id: "00000000-0000-4000-8000-000000000001",
    override_connected_accounts: null,
    override_daily_publishes: null,
    override_storage_bytes: null,
    plan_tier: "free",
    polar_cancel_at_period_end: false,
    polar_current_period_end: null,
    polar_current_period_start: null,
    polar_customer_id: null,
    polar_last_event_at: null,
    polar_subscription_id: null,
    publishing_frozen: false,
    status: "active",
    subscription_status: "none",
    suspended_at: null,
    suspension_reason: null,
    updated_at: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

function fakeClient(options: { publishedToday?: number; row?: EntitlementRow | null } = {}) {
  const queries: string[] = [];
  const client = fakeTransactionClient((sql) => {
    queries.push(sql);
    return Effect.succeed({
      rows: sql.includes("workspace_entitlements")
        ? options.row === null
          ? []
          : [options.row ?? row()]
        : [{ count: String(options.publishedToday ?? 0) }],
    });
  });
  return { client, queries };
}

const instant = new Date("2026-01-01T01:00:00Z");

describe("entitlement gates", () => {
  it("suspension blocks every gate; publishing freeze blocks publishing only", () => {
    const suspended = record({
      status: "suspended",
      suspendedAt: new Date("2026-01-01T00:00:00Z"),
      suspensionReason: "Abuse review",
    });
    expect(entitlementGateError(suspended, "mutation")).toMatchObject({
      code: "workspace_suspended",
      status: 403,
    });
    expect(entitlementGateError(suspended, "publishing")).toMatchObject({
      code: "workspace_suspended",
      status: 403,
    });

    const frozen = record({ publishingFrozen: true });
    expect(entitlementGateError(frozen, "mutation")).toBeNull();
    expect(entitlementGateError(frozen, "publishing")).toMatchObject({
      code: "publishing_frozen",
      status: 403,
    });
    expect(entitlementGateError(record(), "publishing")).toBeNull();
  });

  it("connected-account limit carries typed metadata and honors overrides", () => {
    expect(connectedAccountLimitError(record(), 1)).toBeNull();
    const atLimit = connectedAccountLimitError(record(), 2);
    expect(atLimit).toMatchObject({ code: "connected_account_limit_reached", status: 403 });
    expect(atLimit?.details).toEqual([expect.objectContaining({ actual: 2, limit: 2 })]);

    const overridden = record({
      overrides: { maxConnectedAccounts: 5, maxDailyPublishes: null, maxStorageBytes: null },
    });
    expect(connectedAccountLimitError(overridden, 4)).toBeNull();
    expect(effectiveEntitlementLimits(overridden).maxConnectedAccounts).toBe(5);
  });

  it("storage limit exposes projected bytes against the effective limit", () => {
    expect(storageLimitError(record(), CLOUD_FREE_ENTITLEMENT_LIMITS.maxStorageBytes)).toBeNull();
    const error = storageLimitError(record(), CLOUD_FREE_ENTITLEMENT_LIMITS.maxStorageBytes + 1);
    expect(error).toMatchObject({ code: "storage_limit_reached", status: 403 });
    expect(error?.details).toEqual([
      expect.objectContaining({
        actual: CLOUD_FREE_ENTITLEMENT_LIMITS.maxStorageBytes + 1,
        limit: CLOUD_FREE_ENTITLEMENT_LIMITS.maxStorageBytes,
      }),
    ]);
  });

  it("daily publish limit is a 429 retryable at UTC midnight", () => {
    expect(dailyPublishLimitError(record(), 9, 1, instant)).toBeNull();
    const error = dailyPublishLimitError(record(), 10, 1, instant);
    expect(error).toMatchObject({ code: "daily_publish_limit_reached", status: 429 });
    expect(error?.retryAfterSeconds).toBe(secondsUntilUtcMidnight(instant));
    expect(error?.details).toEqual([expect.objectContaining({ actual: 11, limit: 10 })]);
  });
});

describe("entitlement effects", () => {
  it("selfhost bypasses every check without touching the database", async () => {
    const { client, queries } = fakeClient({
      row: row({ status: "suspended", suspended_at: new Date() }),
    });
    await Effect.runPromise(requireEntitlementAccessEffect(client, {}, "org", "publishing"));
    await Effect.runPromise(requireDailyPublishCapacityEffect(client, {}, "org", 999, instant));
    expect(queries).toEqual([]);
  });

  it("cloud suspension and freeze fail with the typed errors", async () => {
    const suspended = fakeClient({ row: row({ status: "suspended", suspended_at: new Date() }) });
    const suspendedError = await Effect.runPromiseExit(
      requireEntitlementAccessEffect(
        suspended.client,
        { DEPLOYMENT_MODE: "cloud" },
        "org",
        "mutation",
      ),
    );
    expect(suspendedError._tag).toBe("Failure");
    if (suspendedError._tag !== "Failure") throw new Error("expected a suspended failure");
    expect(Cause.squash(suspendedError.cause)).toMatchObject({
      code: "workspace_suspended",
      status: 403,
    });

    const frozen = fakeClient({ row: row({ publishing_frozen: true }) });
    await Effect.runPromise(
      requireEntitlementAccessEffect(
        frozen.client,
        { DEPLOYMENT_MODE: "cloud" },
        "org",
        "mutation",
      ),
    );
    const frozenError = await Effect.runPromiseExit(
      requireEntitlementAccessEffect(
        frozen.client,
        { DEPLOYMENT_MODE: "cloud" },
        "org",
        "publishing",
      ),
    );
    expect(frozenError._tag).toBe("Failure");
    if (frozenError._tag !== "Failure") throw new Error("expected a frozen failure");
    expect(Cause.squash(frozenError.cause)).toMatchObject({
      code: "publishing_frozen",
      status: 403,
    });
  });

  it("daily capacity counts today's distributions in cloud mode", async () => {
    const { client } = fakeClient({ publishedToday: 10 });
    const exit = await Effect.runPromiseExit(
      requireDailyPublishCapacityEffect(client, { DEPLOYMENT_MODE: "cloud" }, "org", 1, instant),
    );
    expect(exit._tag).toBe("Failure");
    if (exit._tag !== "Failure") throw new Error("expected a daily-limit failure");
    const cause = Cause.squash(exit.cause);
    expect(cause).toBeInstanceOf(CoreApiError);
    expect(cause).toMatchObject({ code: "daily_publish_limit_reached", status: 429 });
  });

  it("today's count only treats touched rows as publishes in publish-attempted states", async () => {
    const { client, queries } = fakeClient({ publishedToday: 0 });
    await Effect.runPromise(
      requireDailyPublishCapacityEffect(client, { DEPLOYMENT_MODE: "cloud" }, "org", 1, instant),
    );
    const countQuery = queries.find((sql) => sql.includes("FROM distributions"));
    expect(countQuery).toContain("status IN");
    expect(countQuery).toContain("'queued'");
    expect(countQuery).toContain("'failed'");
    expect(countQuery).not.toContain("'cancelled'");
    expect(countQuery).not.toContain("'scheduled'");
    expect(countQuery).not.toContain("'cancel_requested'");
  });

  it("a missing entitlement row falls back to the tight cloud defaults", async () => {
    const { client } = fakeClient({ row: null });
    const loaded = await Effect.runPromise(loadWorkspaceEntitlementOrDefault(client, "org"));
    expect(loaded.limits).toEqual(CLOUD_FREE_ENTITLEMENT_LIMITS);
    expect(loaded.status).toBe("active");
  });
});
