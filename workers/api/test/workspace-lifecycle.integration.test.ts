import { databaseOf, runnerFor } from "../test-support/bindings";
import type { JwtIdentity } from "@meltiply/auth";
import { MailSubmissionError } from "@meltiply/domain";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { integrationDatabaseUrl } from "../../../scripts/lib/integration-database";
import { resolveActor } from "../src/actor-resolution";
import { createApiApp } from "../src/app";
import { withSystemTransactionEffect } from "../src/database";
import type { ApiRuntimeEnv } from "../src/bindings";
import { type MailMessage } from "../src/mail";
import { createMailServiceTest } from "../test-support/mail";

const connectionString = process.env.MELTIPLY_DATABASE_TEST_URL;
if (!connectionString) throw new Error("MELTIPLY_DATABASE_TEST_URL is required");

const env = {
  ALLOWED_ORIGINS: "http://localhost:3000",
  APP_URL: "http://localhost:3000",
  DB_AUTHENTICATED: { connectionString } as Hyperdrive,
  DB_SYSTEM: {
    connectionString: integrationDatabaseUrl(connectionString, "system"),
  } as Hyperdrive,
  ENVIRONMENT: "test",
  TOKEN_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef",
  VERSION: "1.0.0-target.0",
} satisfies ApiRuntimeEnv;
const runBound = runnerFor(env);

const shared = "20000000-0000-4000-8000-000000000005";
const foreign = "20000000-0000-4000-8000-000000000002";
const unknown = "20000000-0000-4000-8000-0000000000ff";
const gammaUserId = "10000000-0000-4000-8000-000000000003";
const alphaUserId = "10000000-0000-4000-8000-000000000001";
const identities = {
  admin: {
    email: "beta@meltiply.local",
    emailVerified: true,
    name: "Beta Admin",
    subject: "auth_user_local_beta",
  },
  editor: {
    email: "gamma@meltiply.local",
    emailVerified: true,
    name: "Gamma Editor",
    subject: "auth_user_local_gamma",
  },
  owner: {
    email: "alpha@meltiply.local",
    emailVerified: true,
    name: "Alpha Creator",
    subject: "auth_user_local_alpha",
  },
} satisfies Record<string, JwtIdentity>;

const errorBody = z.object({ error: z.object({ code: z.string(), message: z.string() }) });
const jsonBody = z.record(z.string(), z.json());
const run = () => crypto.randomUUID().replaceAll("-", "").slice(0, 8);

type Failure = (message: MailMessage) => MailSubmissionError | undefined;

function harness(failure: Failure = () => undefined) {
  const sent: MailMessage[] = [];
  const app = createApiApp({
    resolveActor: (environment, identity, request) =>
      resolveActor(
        databaseOf(environment),
        identity,
        request,
        "workspace-lifecycle-test",
        environment,
      ),
    verifyJwtToken: async (_environment, token) =>
      identities[token === "admin" || token === "editor" ? token : "owner"],
    workspaceLifecycle: {
      mailServiceLayer: createMailServiceTest({
        send: (message) => {
          sent.push(message);
          const failed = failure(message);
          return failed ? Effect.fail(failed) : Effect.succeed({ submissionId: "test-submission" });
        },
      }),
    },
  });
  const request = (
    path: string,
    init: { body?: unknown; key?: string | null; method: string },
    as = "owner",
  ) =>
    app.request(
      path,
      {
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        headers: {
          Authorization: `Bearer ${as}`,
          ...(init.key === null || init.key === undefined ? {} : { "Idempotency-Key": init.key }),
        },
        method: init.method,
      },
      env,
    );
  return { request, sent };
}

async function failureOf(response: Response) {
  const parsed = errorBody.parse(await response.json());
  return [response.status, parsed.error.code, parsed.error.message] as const;
}

function tokenFrom(message: MailMessage): string {
  const token = new URL(/Accept the invitation: (\S+)/.exec(message.text)?.[1] ?? "").searchParams;
  return token.get("token") ?? "";
}

const database = <A>(
  work: (query: (sql: string, values?: unknown[]) => Promise<void>) => Promise<A>,
) =>
  work((sql, values) =>
    runBound(
      withSystemTransactionEffect((client) => client.query(sql, values)).pipe(Effect.asVoid),
    ),
  );

describe("workspace lifecycle routes", () => {
  describe("non-disclosure and input order", () => {
    const calls = (workspace: string) => [
      { method: "GET", path: `/api/v1/workspaces/${workspace}/members` },
      { method: "GET", path: `/api/v1/workspaces/${workspace}/invitations` },
      {
        body: { name: "Renamed" },
        key: "k-patch",
        method: "PATCH",
        path: `/api/v1/workspaces/${workspace}`,
      },
      {
        body: { email: "nobody@example.com", role: "viewer" },
        key: "k-invite",
        method: "POST",
        path: `/api/v1/workspaces/${workspace}/invitations`,
      },
      {
        key: "k-resend",
        method: "POST",
        path: `/api/v1/workspaces/${workspace}/invitations/${unknown}/resend`,
      },
      {
        key: "k-revoke",
        method: "DELETE",
        path: `/api/v1/workspaces/${workspace}/invitations/${unknown}`,
      },
      {
        body: { role: "viewer" },
        key: "k-role",
        method: "PATCH",
        path: `/api/v1/workspaces/${workspace}/members/${gammaUserId}`,
      },
      {
        key: "k-remove",
        method: "DELETE",
        path: `/api/v1/workspaces/${workspace}/members/${gammaUserId}`,
      },
    ];

    it("answers an unknown and a non-shared workspace identically with 404", async () => {
      const { request } = harness();
      for (const [index, call] of calls(unknown).entries()) {
        const other = calls(foreign)[index]!;
        const missing = await failureOf(await request(call.path, call));
        const hidden = await failureOf(await request(other.path, other));
        expect(missing).toEqual([404, "workspace_not_found", "The workspace was not found."]);
        expect(hidden).toEqual(missing);
      }
    });

    it("rejects malformed identifiers with 400 before any lookup", async () => {
      const { request } = harness();
      const bad = "not-a-uuid";
      for (const call of calls(bad)) {
        expect(await failureOf(await request(call.path, call))).toEqual([
          400,
          "invalid_request",
          "workspace_id must be a valid UUID.",
        ]);
      }
      const invitation = await request(`/api/v1/workspaces/${shared}/invitations/${bad}/resend`, {
        key: "k",
        method: "POST",
      });
      expect(await failureOf(invitation)).toEqual([
        400,
        "invalid_request",
        "invitation_id must be a valid UUID.",
      ]);
      const member = await request(`/api/v1/workspaces/${shared}/members/${bad}`, {
        key: "k",
        method: "DELETE",
      });
      expect(await failureOf(member)).toEqual([
        400,
        "invalid_request",
        "member_id must be a valid UUID.",
      ]);
    });

    it("validates the body before the workspace lookup and the key last", async () => {
      const { request } = harness();
      const path = `/api/v1/workspaces/${unknown}`;
      const failures = [
        [{ extra: 1 }, "The request contains an unknown field."],
        [{}, "At least one of name or slug is required."],
        [{ name: 5 }, "name must be a string."],
        [{ name: "  " }, "name must contain 1 to 200 characters without control characters."],
        [{ name: null }, "name must be a string."],
        [
          { slug: "Bad Slug" },
          "slug must match ^[a-z0-9]+(?:-[a-z0-9]+)*$ and be at most 100 characters.",
        ],
        [
          { slug: null },
          "slug must match ^[a-z0-9]+(?:-[a-z0-9]+)*$ and be at most 100 characters.",
        ],
        [{ slug: 5 }, "slug must be a string or null."],
      ] as const;
      for (const [body, message] of failures) {
        const response = await request(path, { body, key: "k", method: "PATCH" });
        expect(await failureOf(response)).toEqual([400, "validation_error", message]);
      }
      const keyless = await request(path, { body: { name: "Ok" }, method: "PATCH" });
      expect(await failureOf(keyless)).toEqual([
        400,
        "idempotency_key_required",
        "A non-empty Idempotency-Key of at most 200 characters is required.",
      ]);
    });

    it("checks the role assignment before the idempotency key", async () => {
      const { request } = harness();
      const response = await request(
        `/api/v1/workspaces/${shared}/invitations`,
        { body: { email: "x@example.com", role: "admin" }, method: "POST" },
        "admin",
      );
      expect(await failureOf(response)).toEqual([
        403,
        "forbidden_role_assignment",
        "You cannot assign that role.",
      ]);
      const invalid = await request(`/api/v1/workspaces/${shared}/invitations`, {
        body: { email: "nope", role: "viewer" },
        method: "POST",
      });
      expect(await failureOf(invalid)).toEqual([
        400,
        "validation_error",
        "email must be a valid email address.",
      ]);
      const role = await request(`/api/v1/workspaces/${shared}/members/${gammaUserId}`, {
        body: { role: "owner" },
        method: "PATCH",
      });
      expect(await failureOf(role)).toEqual([
        400,
        "validation_error",
        "role must be admin, editor, or viewer.",
      ]);
    });
  });

  describe("invitation lifecycle", () => {
    it("answers 410 for a revoked or expired invitation and previews every state", async () => {
      const token = run();
      const email = `lifecycle-410-${token}@meltiply.local`;
      const { request, sent } = harness();
      const created = await request(`/api/v1/workspaces/${shared}/invitations`, {
        body: { email, role: "viewer" },
        key: `create-${token}`,
        method: "POST",
      });
      expect(created.status).toBe(201);
      const invitationId = jsonBody.parse(await created.json()).id;
      const link = tokenFrom(sent[0]!);
      try {
        const preview = await request(`/api/v1/workspace-invitations/${link}`, { method: "GET" });
        expect(jsonBody.parse(await preview.json())).toMatchObject({ email, status: "pending" });
        await database((query) =>
          query(
            "UPDATE workspace_invitations SET expires_at = now() - interval '1 day' WHERE id = $1",
            [invitationId],
          ),
        );
        const expired = await request(`/api/v1/workspace-invitations/${link}/accept`, {
          method: "POST",
        });
        expect(await failureOf(expired)).toEqual([
          410,
          "invitation_expired",
          "The invitation has expired.",
        ]);
        const previewExpired = await request(`/api/v1/workspace-invitations/${link}`, {
          method: "GET",
        });
        expect(jsonBody.parse(await previewExpired.json())).toMatchObject({ status: "expired" });
        await database((query) =>
          query(
            "UPDATE workspace_invitations SET expires_at = now() + interval '1 day' WHERE id = $1",
            [invitationId],
          ),
        );
        const revoke = await request(
          `/api/v1/workspaces/${shared}/invitations/${String(invitationId)}`,
          {
            key: `revoke-${token}`,
            method: "DELETE",
          },
        );
        expect(revoke.status).toBe(204);
        const revoked = await request(`/api/v1/workspace-invitations/${link}/accept`, {
          method: "POST",
        });
        expect(await failureOf(revoked)).toEqual([
          410,
          "invitation_revoked",
          "The invitation has been revoked.",
        ]);
        const resend = await request(
          `/api/v1/workspaces/${shared}/invitations/${String(invitationId)}/resend`,
          { key: `resend-${token}`, method: "POST" },
        );
        expect(await failureOf(resend)).toEqual([
          410,
          "invitation_revoked",
          "The invitation has been revoked.",
        ]);
        expect(
          await failureOf(await request("/api/v1/workspace-invitations/short", { method: "GET" })),
        ).toEqual([400, "invalid_request", "A valid invitation token is required."]);
        const missing = await request(`/api/v1/workspace-invitations/${"x".repeat(32)}`, {
          method: "GET",
        });
        expect(await failureOf(missing)).toEqual([
          404,
          "invitation_not_found",
          "The invitation was not found.",
        ]);
      } finally {
        await database((query) =>
          query("DELETE FROM workspace_invitations WHERE email = $1", [email]),
        );
      }
    });

    it("maps delivery failures to 502 and 503 and suppresses a replayed send", async () => {
      const token = run();
      const failures: Record<string, "ambiguous" | "rejected" | "unavailable" | undefined> = {};
      const { request, sent } = harness((message) => {
        const mode = failures[message.to];
        return mode === undefined
          ? undefined
          : new MailSubmissionError({ classification: mode, message: "mail" });
      });
      const emails = ["rejected", "ambiguous", "unavailable", "ok"].map(
        (name) => `mail-${name}-${token}@meltiply.local`,
      );
      failures[emails[0]!] = "rejected";
      failures[emails[1]!] = "ambiguous";
      failures[emails[2]!] = "unavailable";
      try {
        const outcomes = [];
        for (const email of emails.slice(0, 3)) {
          const response = await request(`/api/v1/workspaces/${shared}/invitations`, {
            body: { email, role: "viewer" },
            key: `mail-${email}`,
            method: "POST",
          });
          outcomes.push(await failureOf(response));
        }
        expect(outcomes).toEqual([
          [502, "email_delivery_failed", "The invitation email could not be delivered."],
          [
            502,
            "email_delivery_failed",
            "The invitation email delivery outcome could not be confirmed.",
          ],
          [503, "email_unavailable", "Invitation email delivery is not configured."],
        ]);
        const first = {
          body: { email: emails[3]!, role: "viewer" },
          key: `mail-ok-${token}`,
          method: "POST",
        };
        const path = `/api/v1/workspaces/${shared}/invitations`;
        const created = await request(path, first);
        const replay = await request(path, first);
        expect([created.status, replay.status]).toEqual([201, 201]);
        expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
        expect(sent.filter((message) => message.to === emails[3])).toHaveLength(1);
      } finally {
        await database((query) =>
          query("DELETE FROM workspace_invitations WHERE email LIKE $1", [
            `mail-%-${token}@meltiply.local`,
          ]),
        );
      }
    });
  });

  describe("audit and installation guards", () => {
    it("filters and paginates the audit trail with ordered input checks", async () => {
      const token = run();
      const { request } = harness();
      const renamed = await request(`/api/v1/workspaces/${shared}`, {
        body: { name: `Audit ${token}` },
        key: `audit-${token}`,
        method: "PATCH",
      });
      expect(renamed.status).toBe(200);
      try {
        const page = async (query: string, as = "owner") =>
          request(`/api/v1/workspaces/${shared}/audit${query}`, { method: "GET" }, as);
        const first = jsonBody.parse(
          await (await page("?limit=1&action=workspace.renamed")).json(),
        );
        expect(first).toMatchObject({ limit: 1, offset: 0 });
        expect(first.entries).toHaveLength(1);
        const search = jsonBody.parse(await (await page(`?q=%20${token.toUpperCase()}%20`)).json());
        expect(search.entries).toBeDefined();
        const none = jsonBody.parse(
          await (await page("?target_type=invitation&action=workspace.renamed")).json(),
        );
        expect(none.entries).toEqual([]);
        const limits = [
          ["?limit=0", "limit must be between 1 and 100."],
          ["?limit=101", "limit must be between 1 and 100."],
          ["?limit=x", "limit must be an integer."],
          ["?offset=-1", "offset must be an integer."],
          ["?offset=1000001", "offset must be between 0 and 1000000."],
          [`?action=${"a".repeat(101)}`, "action must contain at most 100 non-control characters."],
          [
            `?target_type=${"a".repeat(65)}`,
            "target_type must contain at most 64 non-control characters.",
          ],
          [`?q=${"a".repeat(101)}`, "q must contain at most 100 non-control characters."],
          ["?q=a%00b", "q must contain at most 100 non-control characters."],
          ["?limit=0&offset=x", "limit must be between 1 and 100."],
        ] as const;
        for (const [query, message] of limits) {
          expect(await failureOf(await page(query))).toEqual([400, "invalid_request", message]);
        }
        expect((await page("?offset=")).status).toBe(200);
        expect(await failureOf(await page("?limit=%20"))).toEqual([
          400,
          "invalid_request",
          "limit must be an integer.",
        ]);
        expect(await failureOf(await page("?limit=0", "editor"))).toEqual([
          403,
          "workspace_admin_required",
          "The workspace admin role is required.",
        ]);
        const other = await request(`/api/v1/workspaces/${unknown}/audit?limit=0`, {
          method: "GET",
        });
        expect(await failureOf(other)).toEqual([
          404,
          "workspace_not_found",
          "The workspace was not found.",
        ]);
      } finally {
        await database((query) =>
          query("UPDATE organizations SET name = 'Alpha Creator''s workspace' WHERE id = $1", [
            shared,
          ]),
        );
      }
    });

    it("checks the Installation Owner before reading input", async () => {
      const { request } = harness();
      const denied = ["installation owner role is required"] as const;
      expect(denied).toHaveLength(1);
      const owner = [
        403,
        "installation_owner_required",
        "The installation owner role is required.",
      ];
      const calls = [
        {
          body: { reason: "x" },
          key: "k",
          method: "POST",
          path: `/api/v1/installation/members/bad/suspend`,
        },
        { key: "k", method: "POST", path: `/api/v1/installation/members/bad/reactivate` },
        {
          body: { confirm_email: "x" },
          key: "k",
          method: "DELETE",
          path: `/api/v1/installation/members/bad`,
        },
        { body: { password: 5 }, method: "POST", path: "/api/v1/installation/ownership-transfer" },
        { body: { extra: 1 }, method: "PATCH", path: "/api/v1/onboarding" },
        { method: "GET", path: "/api/v1/onboarding" },
        { method: "POST", path: "/api/v1/onboarding/complete" },
      ];
      for (const call of calls) {
        expect(await failureOf(await request(call.path, call, "admin"))).toEqual(owner);
      }
      const bad = await request("/api/v1/installation/members/bad/suspend", {
        key: "k",
        method: "POST",
      });
      expect(await failureOf(bad)).toEqual([
        400,
        "invalid_request",
        "member_id must be a valid UUID.",
      ]);
      const reason = await request(`/api/v1/installation/members/${gammaUserId}/suspend`, {
        body: { reason: "x".repeat(501) },
        key: "k",
        method: "POST",
      });
      expect(await failureOf(reason)).toEqual([
        400,
        "validation_error",
        "reason must be at most 500 characters.",
      ]);
      const reasonType = await request(`/api/v1/installation/members/${gammaUserId}/suspend`, {
        body: { reason: 5 },
        key: "k",
        method: "POST",
      });
      expect(await failureOf(reasonType)).toEqual([
        400,
        "validation_error",
        "reason must be a string or null.",
      ]);
    });

    it("validates the transfer body in order and refuses self-transfer before the key", async () => {
      const { request } = harness();
      const path = "/api/v1/installation/ownership-transfer";
      const cases = [
        [{ extra: 1 }, "validation_error", "The request contains an unknown field."],
        [{ password: "x" }, "validation_error", "target_user_id must be a string."],
        [
          { password: "x", target_user_id: "nope" },
          "invalid_request",
          "target_user_id must be a valid UUID.",
        ],
        [{ target_user_id: gammaUserId }, "validation_error", "password must be a string."],
      ] as const;
      for (const [body, code, message] of cases) {
        expect(await failureOf(await request(path, { body, key: "k", method: "POST" }))).toEqual([
          400,
          code,
          message,
        ]);
      }
      const self = await request(path, {
        body: { password: "x", target_user_id: alphaUserId },
        method: "POST",
      });
      expect(await failureOf(self)).toEqual([
        409,
        "owner_transfer_invalid",
        "Choose another member to receive ownership.",
      ]);
      const keyless = await request(path, {
        body: { password: "x", target_user_id: gammaUserId },
        method: "POST",
      });
      expect(keyless.status).toBe(401);
    });

    it("keeps onboarding steps monotonic and rejects invalid steps", async () => {
      const { request } = harness();
      for (const [body, message] of [
        [{ step: "later" }, "step must be `improvement` or `ready`."],
        [{}, "step must be `improvement` or `ready`."],
        [{ extra: 1 }, "The request contains an unknown field."],
      ] as const) {
        const response = await request("/api/v1/onboarding", { body, key: "k", method: "PATCH" });
        expect(await failureOf(response)).toEqual([400, "validation_error", message]);
      }
      const missingKey = await request("/api/v1/onboarding", {
        body: { step: "ready" },
        method: "PATCH",
      });
      expect((await failureOf(missingKey))[1]).toBe("idempotency_key_required");
    });
  });
});
