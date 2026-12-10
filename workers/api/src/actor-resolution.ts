import { Effect } from "effect";
import type { JwtIdentity } from "@meltiply/auth";
import type { EffectTransactionClient } from "@meltiply/database";
import { RFC4122_UUID_PATTERN, type DatabaseError } from "@meltiply/domain";

import type { ResolvedActor } from "./actor-types";
import { Database, type DatabaseBinding } from "./bindings";
import { CoreApiError } from "./api-errors";
import { normalizeWorkspaceRole } from "./authorization";
import { lazyWithSystemTransactionEffect } from "./database-module";
import { deploymentMode, type ApiWorkerEnv } from "./env";
import {
  acceptPendingInvitationEffect,
  bootstrapWorkspaceName,
  ensureCloudWorkspace,
} from "./workspace-provisioning";

export type { ResolvedActor } from "./actor-types";

interface InternalUserRow extends Record<string, unknown> {
  auth_user_id: string;
  display_name: string | null;
  email: string;
  id: string;
  installation_owner: boolean;
  suspended_at: Date | string | null;
}

interface WorkspaceRow extends Record<string, unknown> {
  id: string;
  name: string;
  role: string;
  slug: string;
}

function verifiedIdentity(identity: JwtIdentity) {
  const authUserId = identity.subject?.trim();
  const email = identity.email?.trim();
  if (!authUserId || !email) {
    throw new CoreApiError(401, "authentication_required", "Authentication is required.");
  }
  return {
    authUserId,
    email,
    emailVerified: identity.emailVerified !== false,
    name: identity.name ?? null,
  };
}

function ensureInternalUser(
  client: EffectTransactionClient,
  identity: { authUserId: string; email: string; name: string | null },
): Effect.Effect<InternalUserRow, CoreApiError | DatabaseError> {
  return Effect.gen(function* () {
    const collision = yield* client.query<{ id: string }>(
      `SELECT id FROM users
       WHERE lower(email) = lower($1)
         AND (auth_user_id IS NULL OR auth_user_id <> $2)
       LIMIT 1`,
      [identity.email, identity.authUserId],
    );
    if (collision.rows.length > 0) {
      return yield* Effect.fail(
        new CoreApiError(
          409,
          "identity_conflict",
          "The account email is already registered to a different identity.",
        ),
      );
    }
    const upserted = yield* client.query<InternalUserRow>(
      `INSERT INTO users (auth_user_id, email, display_name, avatar_url)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (auth_user_id) DO UPDATE
         SET email = EXCLUDED.email,
             display_name = EXCLUDED.display_name,
             avatar_url = EXCLUDED.avatar_url,
             updated_at = now()
         WHERE users.email IS DISTINCT FROM EXCLUDED.email
            OR users.display_name IS DISTINCT FROM EXCLUDED.display_name
            OR users.avatar_url IS DISTINCT FROM EXCLUDED.avatar_url
       RETURNING id, auth_user_id, email, display_name, installation_owner, suspended_at`,
      [identity.authUserId, identity.email, identity.name?.trim() || null, null],
    );
    const row = upserted.rows[0];
    if (row) return row;
    const existing = yield* client.query<InternalUserRow>(
      `SELECT id, auth_user_id, email, display_name, installation_owner, suspended_at
       FROM users WHERE auth_user_id = $1 LIMIT 1`,
      [identity.authUserId],
    );
    const existingRow = existing.rows[0];
    if (!existingRow) {
      return yield* Effect.fail(
        new CoreApiError(
          500,
          "internal_error",
          "The authenticated identity could not be resolved.",
        ),
      );
    }
    return existingRow;
  });
}

function ensureInstallation(
  client: EffectTransactionClient,
  user: InternalUserRow,
): Effect.Effect<void, DatabaseError> {
  return Effect.gen(function* () {
    yield* client.query(
      `UPDATE users
       SET installation_owner = TRUE, updated_at = now()
       WHERE id = $1
         AND NOT EXISTS (SELECT 1 FROM users WHERE installation_owner)`,
      [user.id],
    );

    const chosenName = yield* bootstrapWorkspaceName(client, user);
    const label = (user.display_name?.trim() || user.email.split("@")[0] || "Meltiply").slice(
      0,
      180,
    );
    yield* client.query(
      `INSERT INTO organizations (name, slug, is_shared)
       SELECT $1, $2, TRUE
       WHERE NOT EXISTS (SELECT 1 FROM organizations WHERE is_shared)
       ON CONFLICT DO NOTHING`,
      [chosenName ?? `${label}'s workspace`, `workspace-${user.id.replaceAll("-", "")}`],
    );
    yield* client.query(
      `UPDATE organizations o
       SET name = $1, updated_at = now()
       WHERE o.is_shared
         AND $1::text IS NOT NULL
         AND o.name IS DISTINCT FROM $1
         AND NOT EXISTS (SELECT 1 FROM installation_onboarding ob WHERE ob.org_id = o.id)`,
      [chosenName],
    );

    yield* client.query(
      `INSERT INTO org_members (org_id, user_id, role)
       SELECT o.id, $1, 'admin'
       FROM organizations o
       JOIN users u ON u.id = $1
       WHERE o.is_shared AND u.installation_owner
       ON CONFLICT (org_id, user_id) DO UPDATE
         SET role = 'admin', updated_at = now()
       WHERE org_members.role IS DISTINCT FROM 'admin'`,
      [user.id],
    );
    yield* client.query(
      `INSERT INTO usage_reconciliation_state (org_id)
       SELECT id FROM organizations WHERE is_shared
       ON CONFLICT (org_id) DO NOTHING`,
    );
    yield* client.query(
      `INSERT INTO workspace_entitlements (org_id)
       SELECT id FROM organizations WHERE is_shared
       ON CONFLICT (org_id) DO NOTHING`,
    );
    yield* client.query(
      `INSERT INTO installation_onboarding (org_id, workspace_name, workspace_named)
       SELECT o.id, $2::text, $2::text IS NOT NULL
       FROM organizations o
       JOIN users u ON u.id = $1 AND u.installation_owner
       WHERE o.is_shared
         AND EXISTS (
           SELECT 1 FROM installation_bootstrap b WHERE b.auth_user_id = u.auth_user_id
         )
       ON CONFLICT (org_id) DO UPDATE
         SET workspace_name = COALESCE(installation_onboarding.workspace_name, EXCLUDED.workspace_name),
             workspace_named = installation_onboarding.workspace_named OR EXCLUDED.workspace_named,
             updated_at = now()`,
      [user.id, chosenName],
    );
  });
}

function resolveWorkspace(
  client: EffectTransactionClient,
  userId: string,
  requestedWorkspaceId: string | undefined,
  cloud: boolean,
): Effect.Effect<WorkspaceRow | null, DatabaseError> {
  return client
    .query<WorkspaceRow>(
      `SELECT o.id, o.name, o.slug, om.role
       FROM org_members om
       JOIN organizations o ON o.id = om.org_id
       WHERE om.user_id = $1
         AND (o.is_shared OR $3::boolean)
         AND ($2::uuid IS NULL OR o.id = $2)
       ORDER BY (CASE WHEN $3::boolean THEN o.slug = $4::text ELSE FALSE END) DESC,
                 om.created_at ASC, o.id ASC
       LIMIT 1`,
      [
        userId,
        requestedWorkspaceId ?? null,
        cloud,
        cloud ? `workspace-${userId.replaceAll("-", "")}` : null,
      ],
    )
    .pipe(Effect.map((result) => result.rows[0] ?? null));
}

function resolvedActor(
  user: InternalUserRow,
  workspace: WorkspaceRow,
  cloud: boolean,
): ResolvedActor {
  const role = user.installation_owner ? "admin" : normalizeWorkspaceRole(workspace.role);
  return {
    authUserId: user.auth_user_id,
    ...(cloud ? { deploymentMode: "cloud" as const } : {}),
    claims: {
      organizationId: workspace.id,
      organizationRole: role,
      subject: user.auth_user_id,
      userId: user.id,
    },
    displayName: user.display_name,
    email: user.email,
    isInstallationOwner: user.installation_owner,
    role,
    userId: user.id,
    workspace: { id: workspace.id, name: workspace.name, slug: workspace.slug },
  };
}

export async function resolveActor(
  database: DatabaseBinding,
  identity: JwtIdentity,
  request: Request,
  requestId: string,
  env: Pick<ApiWorkerEnv, "DEPLOYMENT_MODE">,
): Promise<ResolvedActor> {
  const cloud = deploymentMode(env) === "cloud";
  const verified = verifiedIdentity(identity);
  // Cloud requires an explicit verified flag on the caller-supplied identity;
  // the lenient normalization above only drives selfhost invitation acceptance.
  if (cloud && identity.emailVerified !== true) {
    throw new CoreApiError(403, "email_verification_required", "Verify your email to continue.");
  }

  const requested = request.headers.get("x-workspace-id")?.trim();
  if (requested && !RFC4122_UUID_PATTERN.test(requested)) {
    throw new CoreApiError(
      400,
      "invalid_request",
      "The x-workspace-id header must be a workspace UUID.",
    );
  }

  return Effect.runPromise(
    resolveActorInTransaction(verified, requested || undefined, requestId, cloud).pipe(
      Effect.provideService(Database, database),
    ),
  );
}

function existingMembershipActor(
  client: EffectTransactionClient,
  verified: ReturnType<typeof verifiedIdentity>,
  requested: string | undefined,
  cloud: boolean,
): Effect.Effect<ResolvedActor | null, CoreApiError | DatabaseError> {
  return Effect.gen(function* () {
    const existing = yield* client.query<
      InternalUserRow & {
        workspace_id: string;
        workspace_name: string;
        workspace_slug: string;
        workspace_role: string;
      }
    >(
      `SELECT u.id, u.auth_user_id, u.email, u.display_name,
                u.installation_owner, u.suspended_at,
                o.id AS workspace_id, o.name AS workspace_name,
                o.slug AS workspace_slug, membership.role AS workspace_role
         FROM users u
         JOIN org_members membership ON membership.user_id = u.id
         JOIN organizations o ON o.id = membership.org_id AND (o.is_shared OR $5::boolean)
         WHERE u.auth_user_id = $1 AND u.email = $2
           AND u.display_name IS NOT DISTINCT FROM $3::text
           AND ($4::uuid IS NULL OR o.id = $4)
           AND (NOT u.installation_owner OR membership.role = 'admin')
         ORDER BY (CASE WHEN $5::boolean THEN o.slug = 'workspace-' || replace(u.id::text, '-', '') ELSE FALSE END) DESC,
                 membership.created_at ASC, o.id ASC
         LIMIT 1`,
      [
        verified.authUserId,
        verified.email,
        verified.name?.trim() || null,
        requested ?? null,
        cloud,
      ],
    );
    const current = existing.rows[0];
    if (current) {
      if (current.suspended_at !== null) {
        return yield* Effect.fail(
          new CoreApiError(403, "account_suspended", "This account is suspended."),
        );
      }
      return resolvedActor(
        current,
        {
          id: current.workspace_id,
          name: current.workspace_name,
          slug: current.workspace_slug,
          role: current.workspace_role,
        },
        cloud,
      );
    }
    return null;
  });
}

// Auto-accepting an invitation during provisioning must never roll back the
// personal workspace it rides along with: a seat-capacity or invalid-state
// refusal leaves the invitation pending for the explicit accept endpoint,
// which surfaces the same error on its own. Database failures still fail.
function acceptPendingInvitationBestEffort(
  client: EffectTransactionClient,
  user: InternalUserRow,
  requestId: string,
): Effect.Effect<void, CoreApiError | DatabaseError> {
  return acceptPendingInvitationEffect(client, user, requestId).pipe(
    Effect.catch((error: CoreApiError | DatabaseError) =>
      error instanceof CoreApiError &&
      (error.code === "seat_limit_reached" || error.code === "invalid_state")
        ? Effect.void
        : Effect.fail(error),
    ),
    Effect.asVoid,
  );
}

function resolveActorInTransaction(
  verified: ReturnType<typeof verifiedIdentity>,
  requested: string | undefined,
  requestId: string,
  cloud: boolean,
) {
  return lazyWithSystemTransactionEffect((client) =>
    Effect.gen(function* () {
      const current = yield* existingMembershipActor(client, verified, requested, cloud);
      if (current) return current;
      const user = yield* ensureInternalUser(client, verified);
      if (user.suspended_at !== null) {
        return yield* Effect.fail(
          new CoreApiError(403, "account_suspended", "This account is suspended."),
        );
      }
      if (cloud) {
        yield* ensureCloudWorkspace(client, user);
        if (verified.emailVerified) {
          yield* acceptPendingInvitationBestEffort(client, user, requestId);
        }
      } else {
        yield* ensureInstallation(client, user);
      }
      let workspace = yield* resolveWorkspace(client, user.id, requested || undefined, cloud);
      if (!workspace && verified.emailVerified) {
        if (cloud) {
          yield* acceptPendingInvitationBestEffort(client, user, requestId);
        } else {
          yield* acceptPendingInvitationEffect(client, user, requestId);
        }
        workspace = yield* resolveWorkspace(client, user.id, requested || undefined, cloud);
      }
      const owner = yield* client.query<{ installation_owner: boolean }>(
        "SELECT installation_owner FROM users WHERE id = $1",
        [user.id],
      );
      const isInstallationOwner = owner.rows[0]?.installation_owner === true;
      if (!workspace) {
        return yield* Effect.fail(
          new CoreApiError(
            403,
            requested ? "workspace_forbidden" : "workspace_membership_required",
            requested
              ? "The selected workspace is not accessible to this account."
              : "A Workspace membership is required.",
          ),
        );
      }
      const resolvedRole = normalizeWorkspaceRole(workspace.role);
      if (isInstallationOwner && resolvedRole !== "admin") {
        yield* client.query(
          `UPDATE org_members SET role = 'admin', updated_at = now()
           WHERE org_id = $1 AND user_id = $2`,
          [workspace.id, user.id],
        );
      }
      return resolvedActor({ ...user, installation_owner: isInstallationOwner }, workspace, cloud);
    }),
  );
}
