import { Effect, Layer } from "effect";
import { z } from "zod";
import type { EffectTransactionClient } from "@meltiply/database";
import {
  can,
  isoDateTime,
  isoDateTimeOrNull,
  isWorkspaceRole,
  type DatabaseError,
  type WorkspaceRole,
} from "@meltiply/domain";
import { escapeMailHtml } from "@meltiply/domain/mail-content";
import type { Hono } from "hono";

import type { ResolvedActor } from "./actor-types";
import { CoreApiError } from "./api-errors";
import { OutboundMail, type Database, type ApiWorkerEnvironment } from "./bindings";
import { auditActorFrom, auditActorFromResolved, recordWorkspaceAuditEffect } from "./audit";
import { normalizeWorkspaceRole, requireActor } from "./authorization";
import * as workspaces from "./contract/workspaces";
import { NoContentResult, VerbatimJson } from "./contract/operation";
import { registerMutation, registerQuery } from "./contract/register";
import { sha256Hex } from "./crypto";
import { withSystemTransactionEffect } from "./database";
import { fromPromise } from "./effect/route";
import { requiresEmailVerification, type ApiWorkerEnv } from "./env";
import { hashIdempotencyRequestEffect } from "./idempotency";
import { idempotentInstallationMutation } from "./idempotent-mutation";
import { createMailServiceLive, MailService, type MailMessage } from "./mail";
import { requireSeatCapacityEffect } from "./seats";

const missingWorkspaceViolation = z.object({
  code: z.literal("23503"),
  constraint: z.literal("idempotency_keys_org_id_fkey"),
});

// Reserving the idempotency key precedes the membership check, so a workspace that does not exist
// would fail on the foreign key. Report it as the same 404 that a forbidden workspace receives.
function workspaceMutation<Extra extends Record<string, unknown> = Record<never, never>>(
  ...input: Parameters<typeof idempotentInstallationMutation<Extra>>
): ReturnType<typeof idempotentInstallationMutation<Extra>> {
  return idempotentInstallationMutation(...input).pipe(
    Effect.catchTag(
      "DatabaseError",
      (failure): Effect.Effect<never, CoreApiError | DatabaseError> =>
        missingWorkspaceViolation.safeParse(failure.cause).success
          ? Effect.fail(
              new CoreApiError(404, "workspace_not_found", "The workspace was not found."),
            )
          : Effect.fail(failure),
    ),
  );
}

const unsafeSubjectCharactersPattern = /[\p{Cc}\p{Cf}]+/gu;

const INVITATION_TTL_DAYS = 7;

interface WorkspaceBody {
  created_at: string;
  id: string;
  name: string;
  role: WorkspaceRole;
  slug: string;
  updated_at: string;
}

type MemberStatus = "active" | "suspended";

interface WorkspaceMemberBody {
  avatar_url: string | null;
  created_at: string;
  display_name: string | null;
  email: string;
  is_installation_owner: boolean;
  role: WorkspaceRole;
  status: MemberStatus;
  suspended_at: string | null;
  updated_at: string;
  user_id: string;
}

type InvitationStatus = "accepted" | "expired" | "pending" | "revoked";

interface WorkspaceInvitationBody {
  created_at: string;
  email: string;
  expires_at: string;
  id: string;
  org_id: string;
  role: WorkspaceRole;
  status: InvitationStatus;
  updated_at: string;
}

interface OrganizationRow extends Record<string, unknown> {
  created_at: Date | string;
  id: string;
  name: string;
  slug: string;
  updated_at: Date | string;
}

interface MemberRow extends Record<string, unknown> {
  avatar_url: string | null;
  created_at: Date | string;
  display_name: string | null;
  email: string;
  installation_owner: boolean;
  role: string;
  suspended_at: Date | string | null;
  updated_at: Date | string | null;
  user_id: string;
}

interface InvitationRow extends Record<string, unknown> {
  accepted_at: Date | string | null;
  created_at: Date | string;
  email: string;
  expires_at: Date | string;
  id: string;
  org_id: string;
  revoked_at: Date | string | null;
  role: string;
  updated_at: Date | string;
}

export interface WorkspaceLifecycleDependencies {
  mailServiceLayer?:
    | Layer.Layer<MailService, never, never>
    | ((env: ApiWorkerEnv) => Layer.Layer<MailService, never, never>);
}

function workspaceBody(row: OrganizationRow, role: WorkspaceRole): WorkspaceBody {
  return {
    created_at: isoDateTime(row.created_at),
    id: row.id,
    name: row.name,
    role,
    slug: row.slug,
    updated_at: isoDateTime(row.updated_at),
  };
}

function memberBody(row: MemberRow): WorkspaceMemberBody {
  const suspended = row.suspended_at !== null;
  return {
    avatar_url: row.avatar_url,
    created_at: isoDateTime(row.created_at),
    display_name: row.display_name,
    email: row.email,
    is_installation_owner: row.installation_owner,
    role: normalizeWorkspaceRole(row.role),
    status: suspended ? "suspended" : "active",
    suspended_at: isoDateTimeOrNull(row.suspended_at),
    updated_at: isoDateTime(row.updated_at ?? row.created_at),
    user_id: row.user_id,
  };
}

function invitationStatus(
  row: Pick<InvitationRow, "accepted_at" | "expires_at" | "revoked_at">,
): InvitationStatus {
  if (row.accepted_at !== null) return "accepted";
  if (row.revoked_at !== null) return "revoked";
  return new Date(row.expires_at).getTime() <= Date.now() ? "expired" : "pending";
}

function invitationBody(row: InvitationRow): WorkspaceInvitationBody {
  return {
    created_at: isoDateTime(row.created_at),
    email: row.email,
    expires_at: isoDateTime(row.expires_at),
    id: row.id,
    org_id: row.org_id,
    role: normalizeWorkspaceRole(row.role),
    status: invitationStatus(row),
    updated_at: isoDateTime(row.updated_at),
  };
}

function requireMembership(
  client: EffectTransactionClient,
  workspaceId: string,
  actor: ResolvedActor,
): Effect.Effect<
  { role: WorkspaceRole; workspace: OrganizationRow },
  CoreApiError | DatabaseError
> {
  return client
    .query<OrganizationRow & { member_role: string }>(
      `SELECT o.id, o.name, o.slug, o.created_at, o.updated_at, om.role AS member_role
       FROM organizations o
       JOIN org_members om ON om.org_id = o.id AND om.user_id = $2
       WHERE o.id = $1`,
      [workspaceId, actor.userId],
    )
    .pipe(
      Effect.flatMap((result) => {
        const row = result.rows[0];
        if (!row || !isWorkspaceRole(row.member_role)) {
          return Effect.fail(
            new CoreApiError(404, "workspace_not_found", "The workspace was not found."),
          );
        }
        return Effect.succeed({ role: row.member_role, workspace: row });
      }),
    );
}

function requireAdmin(role: WorkspaceRole): Effect.Effect<void, CoreApiError> {
  return role === "admin"
    ? Effect.void
    : Effect.fail(
        new CoreApiError(403, "workspace_admin_required", "The workspace admin role is required."),
      );
}

function requireAssignableRole(
  actor: ResolvedActor,
  role: WorkspaceRole,
): Effect.Effect<void, CoreApiError> {
  const capability =
    role === "admin"
      ? "member:assign-admin"
      : role === "editor"
        ? "member:assign-editor"
        : "member:assign-viewer";
  return can(actor.role, actor.isInstallationOwner, capability)
    ? Effect.void
    : Effect.fail(
        new CoreApiError(403, "forbidden_role_assignment", "You cannot assign that role."),
      );
}

function forbidAdminPeerMutation(
  actor: ResolvedActor,
  targetRole: WorkspaceRole,
): Effect.Effect<void, CoreApiError> {
  return targetRole === "admin" && !actor.isInstallationOwner
    ? Effect.fail(
        new CoreApiError(
          403,
          "forbidden_role_assignment",
          "Workspace admins cannot modify another admin.",
        ),
      )
    : Effect.void;
}

function resolveMailServiceLayer(
  env: ApiWorkerEnv,
  dependencies: WorkspaceLifecycleDependencies,
): Layer.Layer<MailService, never, OutboundMail> {
  const override = dependencies.mailServiceLayer;
  if (override !== undefined) {
    return typeof override === "function" ? override(env) : override;
  }
  return Layer.unwrap(Effect.map(OutboundMail, (mail) => createMailServiceLive(mail.sender)));
}

function invitationSubjectWorkspaceName(name: string): string {
  const sanitized = name.replace(unsafeSubjectCharactersPattern, " ").trim();
  return sanitized.length > 0 ? sanitized : "your team";
}

function renderInvitationMessage(message: {
  link: string;
  to: string;
  workspaceName: string;
}): MailMessage {
  const workspaceName = escapeMailHtml(message.workspaceName);
  const href = escapeMailHtml(message.link);
  return {
    html: `<p>You have been invited to join the <strong>${workspaceName}</strong> workspace on Meltiply.</p><p><a href="${href}">Accept the invitation</a> — this link expires in 7 days.</p>`,
    subject: `You're invited to ${invitationSubjectWorkspaceName(message.workspaceName)} on Meltiply`,
    text: `You have been invited to join the ${message.workspaceName} workspace on Meltiply.\n\nAccept the invitation: ${message.link}\nThis link expires in 7 days.`,
    to: message.to,
  };
}

function invitationLink(env: ApiWorkerEnv, token: string): string {
  const base = env.APP_URL?.trim();
  if (!base) {
    throw new CoreApiError(503, "service_unavailable", "The frontend URL is unavailable.");
  }
  const url = new URL("/invitations/accept", base);
  url.searchParams.set("token", token);
  return url.toString();
}

function submitInvitationEffect(
  invitation: Pick<WorkspaceInvitationBody, "email" | "id" | "org_id">,
  link: string,
  workspaceName: string,
  operation: string,
  idempotencyKey: string,
  revokeOnDefinitiveFailure: boolean,
): Effect.Effect<void, CoreApiError, Database | MailService> {
  return Effect.gen(function* () {
    const mail = yield* MailService;
    yield* mail.send(renderInvitationMessage({ link, to: invitation.email, workspaceName })).pipe(
      Effect.catchTag("MailSubmissionError", (failure) =>
        Effect.gen(function* () {
          yield* Effect.logWarning("invitation_email_submission_failed").pipe(
            Effect.annotateLogs({
              invitation_id: invitation.id,
              mail_classification: failure.classification,
              mail_error: failure.message,
            }),
          );
          if (failure.classification !== "ambiguous") {
            yield* withSystemTransactionEffect((client) =>
              Effect.gen(function* () {
                yield* client.query(
                  `DELETE FROM idempotency_keys
                   WHERE org_id = $1 AND operation = $2 AND idempotency_key = $3`,
                  [invitation.org_id, operation, idempotencyKey],
                );
                if (revokeOnDefinitiveFailure) {
                  yield* client.query(
                    `UPDATE workspace_invitations
                     SET revoked_at = now(), updated_at = now()
                     WHERE id = $1 AND accepted_at IS NULL`,
                    [invitation.id],
                  );
                }
              }),
            ).pipe(Effect.ignore);
          }
          return yield* Effect.fail(
            failure.classification === "unavailable"
              ? new CoreApiError(
                  503,
                  "email_unavailable",
                  "Invitation email delivery is not configured.",
                )
              : new CoreApiError(
                  502,
                  "email_delivery_failed",
                  failure.classification === "ambiguous"
                    ? "The invitation email delivery outcome could not be confirmed."
                    : "The invitation email could not be delivered.",
                ),
          );
        }),
      ),
    );
  });
}

export function registerWorkspaceLifecycleRoutes(
  app: Hono<ApiWorkerEnvironment>,
  dependencies: WorkspaceLifecycleDependencies = {},
): void {
  registerQuery(app, workspaces.listMyWorkspaces, (c) =>
    Effect.gen(function* () {
      const actor = requireActor(c);
      const personalSlug = `workspace-${actor.userId.replaceAll("-", "")}`;
      const result = yield* withSystemTransactionEffect((client) =>
        client.query<OrganizationRow & { member_role: string }>(
          `SELECT o.id, o.name, o.slug, o.created_at, o.updated_at, om.role AS member_role
           FROM org_members om
           JOIN organizations o ON o.id = om.org_id
           WHERE om.user_id = $1
           ORDER BY om.created_at ASC, (o.slug = $2::text) DESC, o.id ASC`,
          [actor.userId, personalSlug],
        ),
      );
      return {
        workspaces: result.rows.map((row) => ({
          ...workspaceBody(row, normalizeWorkspaceRole(row.member_role)),
          is_personal: row.slug === personalSlug,
        })),
      };
    }),
  );

  registerQuery(app, workspaces.listWorkspaceMembers, (c, { workspaceId }) =>
    Effect.gen(function* () {
      const actor = requireActor(c);
      const members = yield* withSystemTransactionEffect((client) =>
        Effect.gen(function* () {
          const { role } = yield* requireMembership(client, workspaceId, actor);
          yield* requireAdmin(role);
          const result = yield* client.query<MemberRow>(
            `SELECT om.user_id, om.role, om.created_at, om.updated_at,
                      u.email, u.display_name, u.avatar_url, u.suspended_at,
                      u.installation_owner
               FROM org_members om
               JOIN users u ON u.id = om.user_id
               WHERE om.org_id = $1
               ORDER BY om.created_at ASC, om.user_id ASC`,
            [workspaceId],
          );
          return result.rows.map(memberBody);
        }),
      );
      return { members };
    }),
  );

  registerQuery(app, workspaces.listWorkspaceInvitations, (c, { workspaceId }) =>
    Effect.gen(function* () {
      const actor = requireActor(c);
      return yield* withSystemTransactionEffect((client) =>
        Effect.gen(function* () {
          const { role } = yield* requireMembership(client, workspaceId, actor);
          yield* requireAdmin(role);
          const result = yield* client.query<InvitationRow>(
            `SELECT id, org_id, email, role, expires_at, accepted_at,
                      revoked_at, created_at, updated_at
               FROM workspace_invitations
               WHERE org_id = $1
                 AND accepted_at IS NULL
                 AND revoked_at IS NULL
                 AND expires_at > now()
               ORDER BY created_at DESC, id DESC`,
            [workspaceId],
          );
          return { invitations: result.rows.map(invitationBody) };
        }),
      );
    }),
  );

  registerMutation(
    app,
    workspaces.updateWorkspace,
    (
      c,
      { body: { name: nextName, slug: nextSlug }, idempotencyKey: key, params: { workspaceId } },
    ) =>
      Effect.gen(function* () {
        const actor = requireActor(c);
        const requestHash = yield* hashIdempotencyRequestEffect(
          JSON.stringify({ name: nextName ?? null, slug: nextSlug ?? null }),
        );
        const result = yield* workspaceMutation(
          workspaceId,
          "workspace.update",
          key,
          requestHash,
          (client) =>
            Effect.gen(function* () {
              const { role, workspace } = yield* requireMembership(client, workspaceId, actor);
              yield* requireAdmin(role);
              const updated = yield* client.query<OrganizationRow>(
                `UPDATE organizations
                 SET name = COALESCE($2, name),
                     slug = COALESCE($3, slug),
                     updated_at = now()
                 WHERE id = $1
                 RETURNING id, name, slug, created_at, updated_at`,
                [workspaceId, nextName ?? null, nextSlug ?? null],
              );
              const row = updated.rows[0];
              if (!row) {
                return yield* Effect.fail(
                  new CoreApiError(404, "workspace_not_found", "The workspace was not found."),
                );
              }
              yield* recordWorkspaceAuditEffect(client, {
                action: "workspace.renamed",
                actor: auditActorFromResolved(actor),
                after: { name: row.name, slug: row.slug },
                before: { name: workspace.name, slug: workspace.slug },
                orgId: workspaceId,
                requestId: c.get("requestId"),
                targetId: workspaceId,
                targetType: "workspace",
              });
              return {
                body: workspaceBody(row, role),
                status: 200,
              };
            }),
        );
        return new VerbatimJson(result.body, result.replayed);
      }),
  );

  registerMutation(
    app,
    workspaces.createWorkspaceInvitation,
    (c, { body: { email, role }, idempotencyKey: key, params: { workspaceId } }) =>
      Effect.gen(function* () {
        const actor = requireActor(c);
        const requestHash = yield* hashIdempotencyRequestEffect(JSON.stringify({ email, role }));
        const rawToken =
          crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "");
        const tokenHash = yield* Effect.promise(() => sha256Hex(rawToken));
        const result = yield* workspaceMutation(
          workspaceId,
          "workspace.invitation.create",
          key,
          requestHash,
          (client) =>
            Effect.gen(function* () {
              const { role: callerRole, workspace } = yield* requireMembership(
                client,
                workspaceId,
                actor,
              );
              yield* requireAdmin(callerRole);
              yield* client.query("SELECT id FROM organizations WHERE id = $1 FOR UPDATE", [
                workspaceId,
              ]);
              const existingMember = yield* client.query<{ user_id: string }>(
                `SELECT om.user_id
                 FROM org_members om
                 JOIN users u ON u.id = om.user_id
                 WHERE om.org_id = $1 AND lower(u.email) = $2`,
                [workspaceId, email],
              );
              if (existingMember.rows[0]) {
                return yield* Effect.fail(
                  new CoreApiError(
                    409,
                    "workspace_member_exists",
                    "The address is already a workspace member.",
                  ),
                );
              }
              yield* client.query(
                `UPDATE workspace_invitations
                 SET revoked_at = now(), updated_at = now()
                 WHERE org_id = $1 AND email = $2
                   AND accepted_at IS NULL AND revoked_at IS NULL
                   AND expires_at <= now()`,
                [workspaceId, email],
              );
              yield* requireSeatCapacityEffect(client, workspaceId, 1);
              const inserted = yield* client.query<InvitationRow>(
                `INSERT INTO workspace_invitations
                   (org_id, email, role, invited_by, token_hash, expires_at)
                 VALUES ($1, $2, $3, $4, $5, now() + make_interval(days => $6))
                 ON CONFLICT (org_id, email)
                   WHERE accepted_at IS NULL AND revoked_at IS NULL
                 DO NOTHING
                 RETURNING id, org_id, email, role, expires_at, accepted_at,
                           revoked_at, created_at, updated_at`,
                [workspaceId, email, role, actor.userId, tokenHash, INVITATION_TTL_DAYS],
              );
              const invitation = inserted.rows[0];
              if (!invitation) {
                return yield* Effect.fail(
                  new CoreApiError(
                    409,
                    "invitation_pending",
                    "A pending invitation already exists for this address.",
                  ),
                );
              }
              yield* recordWorkspaceAuditEffect(client, {
                action: "invitation.created",
                actor: auditActorFromResolved(actor),
                after: { email, role },
                orgId: workspaceId,
                requestId: c.get("requestId"),
                targetId: invitation.id,
                targetType: "invitation",
              });
              return {
                body: invitationBody(invitation),
                status: 201,
                token: rawToken,
                workspaceName: workspace.name,
              };
            }),
        );
        if (!result.replayed) {
          const link = yield* fromPromise(() => invitationLink(c.env, result.token));
          yield* submitInvitationEffect(
            result.body,
            link,
            result.workspaceName,
            "workspace.invitation.create",
            key,
            true,
          );
        }
        return new VerbatimJson(result.body, result.replayed);
      }),
    (env) => resolveMailServiceLayer(env, dependencies),
    { beforeKey: (c, { body }) => requireAssignableRole(requireActor(c), body.role) },
  );

  registerMutation(
    app,
    workspaces.resendWorkspaceInvitation,
    (c, { idempotencyKey: key, params: { invitationId, workspaceId } }) =>
      Effect.gen(function* () {
        const actor = requireActor(c);
        const requestHash = yield* hashIdempotencyRequestEffect(JSON.stringify({ invitationId }));
        const rawToken =
          crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "");
        const tokenHash = yield* Effect.promise(() => sha256Hex(rawToken));
        const result = yield* workspaceMutation(
          workspaceId,
          "workspace.invitation.resend",
          key,
          requestHash,
          (client) =>
            Effect.gen(function* () {
              const { role, workspace } = yield* requireMembership(client, workspaceId, actor);
              yield* requireAdmin(role);
              const existing = yield* client.query<InvitationRow>(
                `SELECT id, org_id, email, role, expires_at, accepted_at,
                        revoked_at, created_at, updated_at
                 FROM workspace_invitations
                 WHERE id = $1 AND org_id = $2
                 FOR UPDATE`,
                [invitationId, workspaceId],
              );
              const invitation = existing.rows[0];
              if (!invitation) {
                return yield* Effect.fail(
                  new CoreApiError(404, "invitation_not_found", "The invitation was not found."),
                );
              }
              if (invitation.accepted_at !== null) {
                return yield* Effect.fail(
                  new CoreApiError(409, "invitation_used", "The invitation has already been used."),
                );
              }
              if (invitation.revoked_at !== null) {
                return yield* Effect.fail(
                  new CoreApiError(410, "invitation_revoked", "The invitation has been revoked."),
                );
              }
              if (new Date(invitation.expires_at).getTime() <= Date.now()) {
                yield* client.query("SELECT id FROM organizations WHERE id = $1 FOR UPDATE", [
                  workspaceId,
                ]);
                yield* requireSeatCapacityEffect(client, workspaceId, 1);
              }
              const updated = yield* client.query<InvitationRow>(
                `UPDATE workspace_invitations
                 SET token_hash = $3,
                     expires_at = now() + make_interval(days => $4),
                     updated_at = now()
                 WHERE id = $1 AND org_id = $2
                 RETURNING id, org_id, email, role, expires_at, accepted_at,
                           revoked_at, created_at, updated_at`,
                [invitationId, workspaceId, tokenHash, INVITATION_TTL_DAYS],
              );
              yield* recordWorkspaceAuditEffect(client, {
                action: "invitation.resent",
                actor: auditActorFromResolved(actor),
                after: { email: invitation.email, role: invitation.role },
                orgId: workspaceId,
                requestId: c.get("requestId"),
                targetId: invitationId,
                targetType: "invitation",
              });
              const updatedInvitation = updated.rows[0];
              if (!updatedInvitation) {
                return yield* Effect.fail(
                  new CoreApiError(409, "invalid_state", "The invitation no longer exists."),
                );
              }
              return {
                body: invitationBody(updatedInvitation),
                status: 200,
                token: rawToken,
                workspaceName: workspace.name,
              };
            }),
        );
        if (!result.replayed) {
          const link = yield* fromPromise(() => invitationLink(c.env, result.token));
          yield* submitInvitationEffect(
            result.body,
            link,
            result.workspaceName,
            "workspace.invitation.resend",
            key,
            false,
          );
        }
        return new VerbatimJson(result.body, result.replayed);
      }),
    (env) => resolveMailServiceLayer(env, dependencies),
  );

  registerMutation(
    app,
    workspaces.revokeWorkspaceInvitation,
    (c, { idempotencyKey: key, params: { invitationId, workspaceId } }) =>
      Effect.gen(function* () {
        const actor = requireActor(c);
        const requestHash = yield* hashIdempotencyRequestEffect(JSON.stringify({ invitationId }));
        const result = yield* workspaceMutation(
          workspaceId,
          "workspace.invitation.revoke",
          key,
          requestHash,
          (client) =>
            Effect.gen(function* () {
              const { role } = yield* requireMembership(client, workspaceId, actor);
              yield* requireAdmin(role);
              const existing = yield* client.query<InvitationRow>(
                `SELECT id, org_id, email, role, expires_at, accepted_at,
                        revoked_at, created_at, updated_at
                 FROM workspace_invitations
                 WHERE id = $1 AND org_id = $2
                 FOR UPDATE`,
                [invitationId, workspaceId],
              );
              const invitation = existing.rows[0];
              if (!invitation) {
                return yield* Effect.fail(
                  new CoreApiError(404, "invitation_not_found", "The invitation was not found."),
                );
              }
              if (invitation.accepted_at !== null) {
                return yield* Effect.fail(
                  new CoreApiError(409, "invitation_used", "The invitation has already been used."),
                );
              }
              yield* client.query(
                `UPDATE workspace_invitations
                 SET revoked_at = COALESCE(revoked_at, now()), updated_at = now()
                 WHERE id = $1 AND org_id = $2`,
                [invitationId, workspaceId],
              );
              yield* recordWorkspaceAuditEffect(client, {
                action: "invitation.revoked",
                actor: auditActorFromResolved(actor),
                after: { email: invitation.email, role: invitation.role },
                orgId: workspaceId,
                requestId: c.get("requestId"),
                targetId: invitationId,
                targetType: "invitation",
              });
              return { body: null, status: 204 };
            }),
        );
        return new NoContentResult(result.replayed);
      }),
  );

  registerQuery(app, workspaces.getWorkspaceInvitation, (_c, { token }) =>
    Effect.gen(function* () {
      const tokenHash = yield* Effect.promise(() => sha256Hex(token));
      const preview = yield* withSystemTransactionEffect((client) =>
        client.query<{
          accepted_at: Date | string | null;
          email: string;
          expires_at: Date | string;
          revoked_at: Date | string | null;
          role: string;
          workspace_name: string;
        }>(
          `SELECT i.email, i.role, i.expires_at, i.accepted_at, i.revoked_at,
                    o.name AS workspace_name
             FROM workspace_invitations i
             JOIN organizations o ON o.id = i.org_id
             WHERE i.token_hash = $1
             LIMIT 1`,
          [tokenHash],
        ),
      );
      const row = preview.rows[0];
      if (!row) {
        return yield* Effect.fail(
          new CoreApiError(404, "invitation_not_found", "The invitation was not found."),
        );
      }
      return {
        email: row.email,
        expires_at: isoDateTime(row.expires_at),
        role: normalizeWorkspaceRole(row.role),
        status: invitationStatus(row),
        workspace_name: row.workspace_name,
      };
    }),
  );

  registerMutation(app, workspaces.acceptWorkspaceInvitation, (c, { params: { token } }) =>
    Effect.gen(function* () {
      const actor = requireActor(c);
      const tokenHash = yield* Effect.promise(() => sha256Hex(token));
      const outcome = yield* withSystemTransactionEffect((client) =>
        Effect.gen(function* () {
          const invitation = yield* client.query<InvitationRow>(
            `SELECT id, org_id, email, role, expires_at, accepted_at,
                      revoked_at, created_at, updated_at
               FROM workspace_invitations
               WHERE token_hash = $1
               FOR UPDATE`,
            [tokenHash],
          );
          const row = invitation.rows[0];
          if (!row) {
            return yield* Effect.fail(
              new CoreApiError(404, "invitation_not_found", "The invitation was not found."),
            );
          }
          if (row.accepted_at !== null) {
            const existing = yield* client.query<{
              avatar_url: string | null;
              created_at: Date | string;
              display_name: string | null;
              email: string;
              installation_owner: boolean;
              role: string;
              suspended_at: Date | string | null;
              updated_at: Date | string;
              user_id: string;
            }>(
              `SELECT om.user_id, om.role, om.created_at, om.updated_at,
                        u.email, u.display_name, u.avatar_url, u.suspended_at,
                        u.installation_owner
                 FROM org_members om
                 JOIN users u ON u.id = om.user_id
                 WHERE om.org_id = $1 AND om.user_id = $2`,
              [row.org_id, actor.userId],
            );
            const member = existing.rows[0];
            if (member && member.email.toLowerCase() === row.email.toLowerCase()) {
              const organization = yield* client.query<OrganizationRow>(
                `SELECT id, name, slug, created_at, updated_at
                   FROM organizations WHERE id = $1`,
                [row.org_id],
              );
              const workspace = organization.rows[0];
              if (workspace) {
                return {
                  member: memberBody(member),
                  workspace: workspaceBody(workspace, normalizeWorkspaceRole(member.role)),
                };
              }
            }
            return yield* Effect.fail(
              new CoreApiError(409, "invitation_used", "The invitation has already been used."),
            );
          }
          if (row.revoked_at !== null) {
            return yield* Effect.fail(
              new CoreApiError(410, "invitation_revoked", "The invitation has been revoked."),
            );
          }
          if (new Date(row.expires_at).getTime() <= Date.now()) {
            return yield* Effect.fail(
              new CoreApiError(410, "invitation_expired", "The invitation has expired."),
            );
          }
          const user = yield* client.query<{
            display_name: string | null;
            email: string;
            id: string;
            suspended_at: Date | string | null;
          }>(
            `SELECT u.id, u.email, u.display_name, u.suspended_at
               FROM users u
               WHERE u.id = $1`,
            [actor.userId],
          );
          const account = user.rows[0];
          const actorEmail = account?.email.toLowerCase();
          if (!account || !actorEmail || actorEmail !== row.email.toLowerCase()) {
            return yield* Effect.fail(
              new CoreApiError(
                403,
                "invitation_email_mismatch",
                "The invitation was issued to a different email address.",
              ),
            );
          }
          if (account.suspended_at !== null) {
            return yield* Effect.fail(
              new CoreApiError(403, "account_suspended", "This account is suspended."),
            );
          }
          const verified = yield* client.query<{ email_verified: boolean }>(
            `SELECT u."emailVerified" AS email_verified
               FROM "user" u WHERE u.id = $1`,
            [actor.authUserId],
          );
          if (!verified.rows[0]?.email_verified && requiresEmailVerification(c.env)) {
            return yield* Effect.fail(
              new CoreApiError(
                403,
                "email_verification_required",
                "Verify your email before joining the workspace.",
              ),
            );
          }
          yield* client.query("SELECT id FROM organizations WHERE id = $1 FOR UPDATE", [
            row.org_id,
          ]);
          yield* requireSeatCapacityEffect(client, row.org_id);
          const membership = yield* client.query<MemberRow>(
            `INSERT INTO org_members (org_id, user_id, role)
               VALUES ($1, $2, $3)
               ON CONFLICT (org_id, user_id) DO UPDATE
                 SET role = org_members.role
               RETURNING user_id, role, created_at, updated_at,
                         $4::text AS email, $5::text AS display_name,
                         NULL::text AS avatar_url, $6::timestamptz AS suspended_at,
                         FALSE AS installation_owner`,
            [row.org_id, actor.userId, row.role, account.email, account.display_name, null],
          );
          const member = membership.rows[0];
          if (!member) {
            return yield* Effect.fail(
              new CoreApiError(500, "internal_error", "The membership could not be recorded."),
            );
          }
          yield* client.query(
            `UPDATE workspace_invitations
               SET accepted_at = now(), updated_at = now()
               WHERE id = $1 AND accepted_at IS NULL`,
            [row.id],
          );
          yield* recordWorkspaceAuditEffect(client, {
            action: "invitation.accepted",
            actor: auditActorFrom(account),
            after: { email: account.email, role: member.role },
            orgId: row.org_id,
            requestId: c.get("requestId"),
            targetId: row.id,
            targetType: "invitation",
          });
          const organization = yield* client.query<OrganizationRow>(
            `SELECT id, name, slug, created_at, updated_at
               FROM organizations WHERE id = $1`,
            [row.org_id],
          );
          const workspace = organization.rows[0];
          if (!workspace) {
            return yield* Effect.fail(
              new CoreApiError(
                500,
                "internal_error",
                "The workspace membership could not be loaded.",
              ),
            );
          }
          return {
            member: memberBody(member),
            workspace: workspaceBody(workspace, normalizeWorkspaceRole(member.role)),
          };
        }),
      );
      return { replayed: false, value: outcome };
    }),
  );

  registerMutation(
    app,
    workspaces.updateWorkspaceMember,
    (c, { body: { role }, idempotencyKey: key, params: { memberId, workspaceId } }) =>
      Effect.gen(function* () {
        const actor = requireActor(c);
        const requestHash = yield* hashIdempotencyRequestEffect(JSON.stringify({ memberId, role }));
        const result = yield* workspaceMutation(
          workspaceId,
          "workspace.member.update",
          key,
          requestHash,
          (client) =>
            Effect.gen(function* () {
              const { role: callerRole } = yield* requireMembership(client, workspaceId, actor);
              yield* requireAdmin(callerRole);
              const target = yield* client.query<MemberRow>(
                `SELECT om.user_id, om.role, om.created_at, om.updated_at,
                        u.email, u.display_name, u.avatar_url, u.suspended_at,
                        u.installation_owner
                 FROM org_members om
                 JOIN users u ON u.id = om.user_id
                 WHERE om.org_id = $1 AND om.user_id = $2
                 FOR UPDATE OF om`,
                [workspaceId, memberId],
              );
              const member = target.rows[0];
              if (!member) {
                return yield* Effect.fail(
                  new CoreApiError(
                    404,
                    "member_not_found",
                    "The member was not found in this workspace.",
                  ),
                );
              }
              const currentRole = normalizeWorkspaceRole(member.role);
              yield* forbidAdminPeerMutation(actor, currentRole);
              if (member.installation_owner && !actor.isInstallationOwner) {
                return yield* Effect.fail(
                  new CoreApiError(
                    403,
                    "forbidden_role_assignment",
                    "The installation owner's role cannot be changed.",
                  ),
                );
              }
              if (member.installation_owner && role !== "admin") {
                return yield* Effect.fail(
                  new CoreApiError(
                    409,
                    "owner_role_required",
                    "Transfer installation ownership before changing the owner's workspace role.",
                  ),
                );
              }
              if (currentRole === "admin" && role !== "admin") {
                const admins = yield* client.query<{ count: string }>(
                  `SELECT count(*)::text AS count
                   FROM org_members
                   WHERE org_id = $1 AND role = 'admin'`,
                  [workspaceId],
                );
                if (Number(admins.rows[0]?.count ?? "0") <= 1) {
                  return yield* Effect.fail(
                    new CoreApiError(
                      409,
                      "last_admin",
                      "The last workspace admin cannot be demoted.",
                    ),
                  );
                }
              }
              const updated = yield* client.query<MemberRow>(
                `UPDATE org_members om
                 SET role = $3, updated_at = now()
                 FROM users u
                 WHERE om.org_id = $1 AND om.user_id = $2 AND u.id = om.user_id
                 RETURNING om.user_id, om.role, om.created_at, om.updated_at,
                           u.email, u.display_name, u.avatar_url, u.suspended_at,
                           u.installation_owner`,
                [workspaceId, memberId, role],
              );
              yield* recordWorkspaceAuditEffect(client, {
                action: "member.role_changed",
                actor: auditActorFromResolved(actor),
                after: { role },
                before: { role: currentRole },
                orgId: workspaceId,
                requestId: c.get("requestId"),
                targetId: memberId,
                targetType: "member",
              });
              const updatedMember = updated.rows[0];
              if (!updatedMember) {
                return yield* Effect.fail(
                  new CoreApiError(409, "invalid_state", "The member no longer exists."),
                );
              }
              return {
                body: memberBody(updatedMember),
                status: 200,
              };
            }),
        );
        return new VerbatimJson(result.body, result.replayed);
      }),
    undefined,
    { beforeKey: (c, { body }) => requireAssignableRole(requireActor(c), body.role) },
  );

  registerMutation(
    app,
    workspaces.removeWorkspaceMember,
    (c, { idempotencyKey: key, params: { memberId, workspaceId } }) =>
      Effect.gen(function* () {
        const actor = requireActor(c);
        const requestHash = yield* hashIdempotencyRequestEffect(JSON.stringify({ memberId }));
        const result = yield* workspaceMutation(
          workspaceId,
          "workspace.member.remove",
          key,
          requestHash,
          (client) =>
            Effect.gen(function* () {
              const { role: callerRole } = yield* requireMembership(client, workspaceId, actor);
              const target = yield* client.query<MemberRow>(
                `SELECT om.user_id, om.role, om.created_at, om.updated_at,
                        u.email, u.display_name, u.avatar_url, u.suspended_at,
                        u.installation_owner
                 FROM org_members om
                 JOIN users u ON u.id = om.user_id
                 WHERE om.org_id = $1 AND om.user_id = $2
                 FOR UPDATE OF om`,
                [workspaceId, memberId],
              );
              const member = target.rows[0];
              if (!member) {
                return yield* Effect.fail(
                  new CoreApiError(
                    404,
                    "member_not_found",
                    "The member was not found in this workspace.",
                  ),
                );
              }
              const selfRemoval = memberId === actor.userId;
              if (!selfRemoval) {
                yield* requireAdmin(callerRole);
                yield* forbidAdminPeerMutation(actor, normalizeWorkspaceRole(member.role));
              }
              if (member.installation_owner) {
                return yield* Effect.fail(
                  new CoreApiError(
                    409,
                    "owner_self_removal",
                    "Transfer installation ownership before removing the owner.",
                  ),
                );
              }
              if (member.role === "admin") {
                const admins = yield* client.query<{ count: string }>(
                  `SELECT count(*)::text AS count
                   FROM org_members
                   WHERE org_id = $1 AND role = 'admin'`,
                  [workspaceId],
                );
                if (Number(admins.rows[0]?.count ?? "0") <= 1) {
                  return yield* Effect.fail(
                    new CoreApiError(
                      409,
                      "last_admin",
                      "The last workspace admin cannot be removed.",
                    ),
                  );
                }
              }
              yield* client.query(
                `DELETE FROM org_members
                 WHERE org_id = $1 AND user_id = $2`,
                [workspaceId, memberId],
              );
              yield* recordWorkspaceAuditEffect(client, {
                action: "member.removed",
                actor: auditActorFromResolved(actor),
                before: { role: member.role },
                orgId: workspaceId,
                requestId: c.get("requestId"),
                targetId: memberId,
                targetType: "member",
              });
              return { body: null, status: 204 };
            }),
        );
        return new NoContentResult(result.replayed);
      }),
  );
}
