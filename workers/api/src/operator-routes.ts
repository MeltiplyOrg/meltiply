import { errorMessage, type DatabaseError } from "@meltiply/domain";
import { Effect } from "effect";
import type { Context, Hono } from "hono";

import { CoreApiError } from "./api-errors";
import { listOperatorAuditEntries } from "./contract/operator-audit";
import { resolveOperatorDistribution } from "./contract/operator";
import {
  banOperatorUser,
  inspectOperatorUser,
  inspectOperatorWorkspace,
  searchOperatorUsers,
  searchOperatorWorkspaces,
  setOperatorPublishingFrozen,
  setOperatorWorkspaceOverrides,
  suspendOperatorWorkspace,
  unbanOperatorUser,
  unsuspendOperatorWorkspace,
} from "./contract/operator-management";
import { registerMutation, registerQuery, type MutationResult } from "./contract/register";
import type { ApiWorkerEnvironment, Database } from "./bindings";
import type { MutationOperation } from "./contract/operation";
import {
  endImpersonation,
  getImpersonationStatus,
  impersonateOperatorUser,
} from "./contract/impersonation";
import type { OperatorImpersonationService } from "./operator-impersonation";
import type { OperatorManagementService } from "./operator-management";
import type { OperatorReconciliationService } from "./operator-resolution";

export interface OperatorRouteDependencies {
  operatorImpersonationService?: OperatorImpersonationService;
  operatorManagementService?: OperatorManagementService;
  operatorReconciliationService?: OperatorReconciliationService;
}

function loadOperatorModule<T>(load: () => Promise<T>, label: string) {
  return Effect.tryPromise({
    catch: (cause) =>
      cause instanceof CoreApiError
        ? cause
        : new CoreApiError(500, "internal_error", errorMessage(cause, label)),
    try: load,
  });
}

function lazyOperatorReconciliationService(): OperatorReconciliationService {
  const load = () =>
    loadOperatorModule(
      async () => (await import("./operator-reconciliation")).createOperatorReconciliationService(),
      "The reconciliation service could not be loaded.",
    );

  return {
    resolveDistribution(...arguments_) {
      return Effect.flatMap(load(), (service) => service.resolveDistribution(...arguments_));
    },
  };
}

function lazyOperatorImpersonationService(): OperatorImpersonationService {
  const load = () =>
    loadOperatorModule(
      async () => (await import("./operator-impersonation")).createOperatorImpersonationService(),
      "The impersonation service could not be loaded.",
    );

  return {
    current: (...args) => Effect.flatMap(load(), (s) => s.current(...args)),
    end: (...args) => Effect.flatMap(load(), (s) => s.end(...args)),
    start: (...args) => Effect.flatMap(load(), (s) => s.start(...args)),
  };
}

function lazyOperatorManagementService(): OperatorManagementService {
  const load = () =>
    loadOperatorModule(
      async () => (await import("./operator-management")).createOperatorManagementService(),
      "The operator management service could not be loaded.",
    );

  return {
    banUser: (...args) => Effect.flatMap(load(), (s) => s.banUser(...args)),
    inspectUser: (...args) => Effect.flatMap(load(), (s) => s.inspectUser(...args)),
    listAudit: (...args) => Effect.flatMap(load(), (s) => s.listAudit(...args)),
    inspectWorkspace: (...args) => Effect.flatMap(load(), (s) => s.inspectWorkspace(...args)),
    searchUsers: (...args) => Effect.flatMap(load(), (s) => s.searchUsers(...args)),
    searchWorkspaces: (...args) => Effect.flatMap(load(), (s) => s.searchWorkspaces(...args)),
    setPublishingFrozen: (...args) => Effect.flatMap(load(), (s) => s.setPublishingFrozen(...args)),
    setWorkspaceOverrides: (...args) =>
      Effect.flatMap(load(), (s) => s.setWorkspaceOverrides(...args)),
    suspendWorkspace: (...args) => Effect.flatMap(load(), (s) => s.suspendWorkspace(...args)),
    unbanUser: (...args) => Effect.flatMap(load(), (s) => s.unbanUser(...args)),
  };
}

export function registerOperatorRoutes(
  app: Hono<ApiWorkerEnvironment>,
  dependencies: OperatorRouteDependencies = {},
): void {
  const service = dependencies.operatorReconciliationService ?? lazyOperatorReconciliationService();
  const management = dependencies.operatorManagementService ?? lazyOperatorManagementService();
  const impersonation =
    dependencies.operatorImpersonationService ?? lazyOperatorImpersonationService();

  registerMutation(app, resolveOperatorDistribution, (c, { body, idempotencyKey, params }) =>
    Effect.map(
      service.resolveDistribution(
        c.env,
        c.get("operator"),
        params.id,
        body,
        idempotencyKey,
        c.get("requestId"),
      ),
      (result) => ({
        replayed: result.replayed,
        value: {
          audit_id: result.auditId,
          distribution_id: result.distributionId,
          status: result.status,
        },
      }),
    ),
  );

  registerOperatorManagementRoutes(app, management, impersonation);
}

function registerOperatorManagementRoutes(
  app: Hono<ApiWorkerEnvironment>,
  management: OperatorManagementService,
  impersonation: OperatorImpersonationService,
): void {
  registerQuery(app, searchOperatorUsers, (c, _params, query) =>
    management.searchUsers(c.get("operator"), query, c.get("requestId")),
  );
  registerQuery(app, listOperatorAuditEntries, (c, _params, query) =>
    management.listAudit(c.get("operator"), query, c.get("requestId")),
  );
  registerQuery(app, inspectOperatorUser, (c, { userId }) =>
    management.inspectUser(c.get("operator"), userId, c.get("requestId")),
  );
  registerQuery(app, searchOperatorWorkspaces, (c, _params, query) =>
    management.searchWorkspaces(c.get("operator"), query, c.get("requestId")),
  );
  registerQuery(app, inspectOperatorWorkspace, (c, { workspaceId }) =>
    management.inspectWorkspace(c.get("operator"), workspaceId, c.get("requestId")),
  );
  registerOperatorMutations(app, management);
  registerOperatorMutation(app, impersonateOperatorUser, (c, { body, idempotencyKey, params }) =>
    impersonation.start(
      c.env,
      c.get("operator"),
      params.userId,
      body.reason,
      idempotencyKey,
      c.get("requestId"),
    ),
  );
  registerQuery(app, getImpersonationStatus, (c) =>
    impersonation.current(c.env, c.get("identity")),
  );
  registerMutation(app, endImpersonation, (c) =>
    Effect.map(impersonation.end(c.get("identity"), c.get("requestId")), (result) => ({
      replayed: false,
      value: result,
    })),
  );
}

function registerOperatorMutation<Params, Body, Success>(
  app: Hono<ApiWorkerEnvironment>,
  operation: MutationOperation<Params, Body, Success>,
  run: (
    c: Context<ApiWorkerEnvironment>,
    input: { body: Body; idempotencyKey: string; params: Params },
  ) => Effect.Effect<MutationResult<Success>, CoreApiError | DatabaseError, Database>,
): void {
  registerMutation(app, operation, (c, input) => run(c, input));
}

function registerOperatorMutations(
  app: Hono<ApiWorkerEnvironment>,
  management: OperatorManagementService,
): void {
  registerOperatorMutation(app, banOperatorUser, (c, { body, idempotencyKey, params }) =>
    management.banUser(
      c.get("operator"),
      params.userId,
      body.reason,
      idempotencyKey,
      c.get("requestId"),
    ),
  );
  registerOperatorMutation(app, unbanOperatorUser, (c, { body, idempotencyKey, params }) =>
    management.unbanUser(
      c.get("operator"),
      params.userId,
      body.reason,
      idempotencyKey,
      c.get("requestId"),
    ),
  );
  registerOperatorWorkspaceMutations(app, management);
}

function registerOperatorWorkspaceMutations(
  app: Hono<ApiWorkerEnvironment>,
  management: OperatorManagementService,
): void {
  registerOperatorMutation(app, suspendOperatorWorkspace, (c, { body, idempotencyKey, params }) =>
    management.suspendWorkspace(
      c.get("operator"),
      params.workspaceId,
      "suspend",
      body.reason,
      idempotencyKey,
      c.get("requestId"),
    ),
  );
  registerOperatorMutation(app, unsuspendOperatorWorkspace, (c, { body, idempotencyKey, params }) =>
    management.suspendWorkspace(
      c.get("operator"),
      params.workspaceId,
      "unsuspend",
      body.reason,
      idempotencyKey,
      c.get("requestId"),
    ),
  );
  registerOperatorMutation(
    app,
    setOperatorPublishingFrozen,
    (c, { body, idempotencyKey, params }) =>
      management.setPublishingFrozen(
        c.get("operator"),
        params.workspaceId,
        body.frozen,
        body.reason,
        idempotencyKey,
        c.get("requestId"),
      ),
  );
  registerOperatorMutation(
    app,
    setOperatorWorkspaceOverrides,
    (c, { body, idempotencyKey, params }) =>
      management.setWorkspaceOverrides(
        c.get("operator"),
        params.workspaceId,
        {
          maxConnectedAccounts: body.max_connected_accounts,
          maxDailyPublishes: body.max_daily_publishes,
          maxStorageBytes: body.max_storage_bytes,
          planTier: body.plan_tier,
          reason: body.reason,
        },
        idempotencyKey,
        c.get("requestId"),
      ),
  );
}
