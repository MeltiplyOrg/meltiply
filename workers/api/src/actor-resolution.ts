import { Effect } from "effect";
import type { JwtIdentity } from "@meltiply/auth";
import type { EffectTransactionClient } from "@meltiply/database";
import { RFC4122_UUID_PATTERN, type DatabaseError } from "@meltiply/domain";

import type { ResolvedActor } from "./actor-types";
import { Database, type DatabaseBinding } from "./bindings";
import { CoreApiError } from "./api-errors";
import { normalizeWorkspaceRole } from "./authorization";
import { lazyWithSystemTransactionEffect } from "./database-module";
import { deploymentSettings, type DeploymentSettings, type DeploymentSettingsEnv } from "./env";
import { acceptPendingInvitationEffect, ensurePersonalWorkspace } from "./workspace-provisioning";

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
    impersonatedBy: identity.impersonatedBy ?? null,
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

// Default workspace: the caller's oldest membership. Personal and invited
// memberships created in the same provisioning transaction tie on now()
// timestamps, so the personal slug wins the tie. Pre-unification members
// keep landing on their original workspace because that membership is older
// than any personal workspace created after the upgrade.
function resolveWorkspace(
  client: EffectTransactionClient,
  userId: string,
  requestedWorkspaceId: string | undefined,
): Effect.Effect<WorkspaceRow | null, DatabaseError> {
  return client
    .query<WorkspaceRow>(
      `SELECT o.id, o.name, o.slug, om.role
       FROM org_members om
       JOIN organizations o ON o.id = om.org_id
       WHERE om.user_id = $1
         AND ($2::uuid IS NULL OR o.id = $2)
       ORDER BY om.created_at ASC, (o.slug = $3::text) DESC, o.id ASC
       LIMIT 1`,
      [userId, requestedWorkspaceId ?? null, `workspace-${userId.replaceAll("-", "")}`],
    )
    .pipe(Effect.map((result) => result.rows[0] ?? null));
}

function resolvedActor(
  user: InternalUserRow,
  workspace: WorkspaceRow,
  impersonatedBy?: string | null,
): ResolvedActor {
  const role = user.installation_owner ? "admin" : normalizeWorkspaceRole(workspace.role);
  return {
    authUserId: user.auth_user_id,
    ...(impersonatedBy ? { impersonatedBy } : {}),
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
  env: DeploymentSettingsEnv,
): Promise<ResolvedActor> {
  const settings = deploymentSettings(env);
  const verified = verifiedIdentity(identity);
  // When verification is required, demand an explicit verified flag on the
  // caller-supplied identity; the lenient normalization above only drives
  // invitation acceptance on installs that do not require verification.
  if (settings.requireEmailVerification && identity.emailVerified !== true) {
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
    resolveActorInTransaction(verified, requested || undefined, requestId, settings).pipe(
      Effect.provideService(Database, database),
    ),
  );
}

function existingMembershipActor(
  client: EffectTransactionClient,
  verified: ReturnType<typeof verifiedIdentity>,
  requested: string | undefined,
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
         JOIN organizations o ON o.id = membership.org_id
         WHERE u.auth_user_id = $1 AND u.email = $2
           AND u.display_name IS NOT DISTINCT FROM $3::text
           AND ($4::uuid IS NULL OR o.id = $4)
           AND (NOT u.installation_owner OR membership.role = 'admin')
         ORDER BY membership.created_at ASC,
                 (o.slug = 'workspace-' || replace(u.id::text, '-', '')) DESC,
                 o.id ASC
         LIMIT 1`,
      [verified.authUserId, verified.email, verified.name?.trim() || null, requested ?? null],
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
        verified.impersonatedBy,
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
  settings: DeploymentSettings,
) {
  return lazyWithSystemTransactionEffect((client) =>
    Effect.gen(function* () {
      const current = yield* existingMembershipActor(client, verified, requested);
      if (current) return current;
      const user = yield* ensureInternalUser(client, verified);
      if (user.suspended_at !== null) {
        return yield* Effect.fail(
          new CoreApiError(403, "account_suspended", "This account is suspended."),
        );
      }
      yield* ensurePersonalWorkspace(client, user, settings);
      if (verified.emailVerified) {
        yield* acceptPendingInvitationBestEffort(client, user, requestId);
      }
      const workspace = yield* resolveWorkspace(client, user.id, requested || undefined);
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
      return resolvedActor(
        { ...user, installation_owner: isInstallationOwner },
        workspace,
        verified.impersonatedBy,
      );
    }),
  );
}
