import { Effect } from "effect";
import type { EffectTransactionClient } from "@meltiply/database";
import { ensureWorkspaceEntitlement } from "@meltiply/database/entitlements";
import { isWorkspaceRole, type DatabaseError } from "@meltiply/domain";

import { CoreApiError } from "./api-errors";
import { auditActorFrom, recordWorkspaceAuditEffect } from "./audit";
import type { DeploymentSettings } from "./env";
import { requireSeatCapacityEffect } from "./seats";

export interface ProvisioningUser extends Record<string, unknown> {
  auth_user_id: string;
  display_name: string | null;
  email: string;
  id: string;
  installation_owner?: boolean;
}

function bootstrapWorkspaceName(
  client: EffectTransactionClient,
  user: ProvisioningUser,
): Effect.Effect<string | null, DatabaseError> {
  return Effect.gen(function* () {
    const recorded = yield* client.query<{ workspace_name: string | null }>(
      `SELECT workspace_name FROM installation_bootstrap WHERE auth_user_id = $1`,
      [user.auth_user_id],
    );
    if (recorded.rows.length > 0) return recorded.rows[0]?.workspace_name ?? null;
    const recovered = yield* client.query<{ workspace_name: string | null }>(
      `UPDATE installation_bootstrap_intent
       SET auth_user_id = $2
       WHERE lower(email) = lower($1) AND auth_user_id IS NULL
       RETURNING workspace_name`,
      [user.email, user.auth_user_id],
    );
    const intent = recovered.rows[0];
    if (!intent) return null;
    yield* client.query(
      `INSERT INTO installation_bootstrap (auth_user_id, workspace_name)
       VALUES ($1, $2)
       ON CONFLICT (auth_user_id) DO NOTHING`,
      [user.auth_user_id, intent.workspace_name],
    );
    return intent.workspace_name;
  });
}

// Every user gets one personal workspace in both deployment modes: the
// deterministic slug is the idempotency key, so concurrent or retried
// resolution converges on one workspace. Invited users additionally join the
// inviter's workspace through invitation acceptance; the personal workspace
// is only their default when no earlier membership exists (see
// actor-resolution ordering), which keeps pre-unification selfhost members
// landing on the workspace that already holds their content.
export function ensurePersonalWorkspace(
  client: EffectTransactionClient,
  user: ProvisioningUser,
  settings: Pick<DeploymentSettings, "setupSecretRequired">,
): Effect.Effect<void, CoreApiError | DatabaseError> {
  return Effect.gen(function* () {
    const chosenName = yield* bootstrapWorkspaceName(client, user);
    const label = (user.display_name?.trim() || user.email.split("@")[0] || "Meltiply").slice(
      0,
      180,
    );
    const slug = `workspace-${user.id.replaceAll("-", "")}`;
    yield* client.query(
      `INSERT INTO organizations (name, slug)
       VALUES ($1, $2)
       ON CONFLICT (slug) DO NOTHING`,
      [chosenName ?? `${label}'s workspace`, slug],
    );
    const existing = yield* client.query<{ id: string }>(
      `SELECT id FROM organizations WHERE slug = $1 LIMIT 1`,
      [slug],
    );
    const orgId = existing.rows[0]?.id;
    if (!orgId) {
      return yield* Effect.fail(
        new CoreApiError(500, "internal_error", "The default workspace could not be resolved."),
      );
    }
    yield* client.query(
      `INSERT INTO org_members (org_id, user_id, role)
       VALUES ($1, $2, 'admin')
       ON CONFLICT (org_id, user_id) DO UPDATE
         SET role = 'admin', updated_at = now()
       WHERE org_members.role IS DISTINCT FROM 'admin'`,
      [orgId, user.id],
    );
    yield* client.query(
      `INSERT INTO usage_reconciliation_state (org_id)
       VALUES ($1)
       ON CONFLICT (org_id) DO NOTHING`,
      [orgId],
    );
    yield* ensureWorkspaceEntitlement(client, orgId);
    if (settings.setupSecretRequired) {
      // Selfhost defaults: the first resolved user becomes the Installation
      // Owner. Promotion happens at most once (the partial unique index is
      // the final arbiter); onboarding state is recorded only for the user
      // promoted by this call, never duplicated onto a returning owner.
      const promoted = yield* client.query<{ id: string }>(
        `UPDATE users
         SET installation_owner = TRUE, updated_at = now()
         WHERE id = $1
           AND NOT EXISTS (SELECT 1 FROM users WHERE installation_owner)
         RETURNING id`,
        [user.id],
      );
      if (!user.installation_owner && promoted.rows.length > 0) {
        yield* client.query(
          `INSERT INTO installation_onboarding (org_id, workspace_name, workspace_named)
           SELECT o.id, $2::text, $2::text IS NOT NULL
           FROM organizations o
           JOIN users u ON u.id = $1 AND u.installation_owner
           WHERE o.id = $3
             AND EXISTS (
               SELECT 1 FROM installation_bootstrap b WHERE b.auth_user_id = u.auth_user_id
             )
           ON CONFLICT (org_id) DO UPDATE
             SET workspace_name = COALESCE(installation_onboarding.workspace_name, EXCLUDED.workspace_name),
                 workspace_named = installation_onboarding.workspace_named OR EXCLUDED.workspace_named,
                 updated_at = now()`,
          [user.id, chosenName, orgId],
        );
      }
    }
  });
}

interface InvitationRow extends Record<string, unknown> {
  accepted_at: Date | string | null;
  email: string;
  expires_at: Date | string;
  id: string;
  org_id: string;
  revoked_at: Date | string | null;
  role: string;
}

export function acceptPendingInvitationEffect(
  client: EffectTransactionClient,
  user: ProvisioningUser,
  requestId: string,
): Effect.Effect<boolean, CoreApiError | DatabaseError> {
  return Effect.gen(function* () {
    const pending = yield* client.query<InvitationRow>(
      `SELECT id, org_id, email, role, expires_at, accepted_at, revoked_at
       FROM workspace_invitations
       WHERE lower(email) = lower($1)
         AND accepted_at IS NULL
         AND revoked_at IS NULL
         AND expires_at > now()
       ORDER BY created_at, id
       LIMIT 1
       FOR UPDATE`,
      [user.email],
    );
    const invitation = pending.rows[0];
    if (!invitation) return false;
    if (!isWorkspaceRole(invitation.role)) {
      return yield* Effect.fail(
        new CoreApiError(409, "invalid_state", "The invitation carries an unsupported role."),
      );
    }
    yield* client.query("SELECT id FROM organizations WHERE id = $1 FOR UPDATE", [
      invitation.org_id,
    ]);
    yield* requireSeatCapacityEffect(client, invitation.org_id);
    const membership = yield* client.query<{ role: string }>(
      `INSERT INTO org_members (org_id, user_id, role)
       VALUES ($1, $2, $3)
       ON CONFLICT (org_id, user_id) DO NOTHING
       RETURNING role`,
      [invitation.org_id, user.id, invitation.role],
    );
    yield* client.query(
      `UPDATE workspace_invitations
       SET accepted_at = now(), updated_at = now()
       WHERE id = $1 AND accepted_at IS NULL`,
      [invitation.id],
    );
    yield* recordWorkspaceAuditEffect(client, {
      action: "invitation.accepted",
      actor: auditActorFrom(user),
      after: {
        email: invitation.email,
        role: membership.rows[0]?.role ?? invitation.role,
      },
      orgId: invitation.org_id,
      requestId,
      targetId: invitation.id,
      targetType: "invitation",
    });
    return true;
  });
}
