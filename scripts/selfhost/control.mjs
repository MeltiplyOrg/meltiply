import { createServer } from "node:http";
import { chmod, rm } from "node:fs/promises";
import { createHmac, randomUUID } from "node:crypto";
import pg from "pg";
import { z } from "zod";

const commandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("status") }).strict(),
  z
    .object({ action: z.literal("token"), email: z.email(), subject: z.string().min(1).max(200) })
    .strict(),
  z.object({ action: z.literal("promote-owner"), email: z.email() }).strict(),
  z
    .object({
      action: z.literal("replay"),
      queue: z.string(),
      limit: z.number().int().min(1).max(1000).default(100),
    })
    .strict(),
  z.object({ action: z.literal("probe-write"), id: z.uuid(), organizationId: z.uuid() }).strict(),
  z.object({ action: z.literal("probe-read"), id: z.uuid(), organizationId: z.uuid() }).strict(),
  z
    .object({ action: z.literal("workflow-probe-write"), id: z.uuid(), organizationId: z.uuid() })
    .strict(),
  z.object({ action: z.literal("workflow-probe-read"), id: z.uuid() }).strict(),
  z.object({ action: z.literal("dlq-probe"), id: z.uuid(), organizationId: z.uuid() }).strict(),
  z.object({ action: z.literal("dlq-release"), id: z.uuid() }).strict(),
]);

export async function startControl(diagnostics, jobs, queuePolicies, secret, systemDatabaseUrl) {
  const socket = "/tmp/meltiply-admin.sock";
  await rm(socket, { force: true });
  const handleCommand = async (request, response) => {
    try {
      let text = "";
      for await (const chunk of request) {
        text += chunk;
        if (Buffer.byteLength(text) > 4096) throw new TypeError("Command too large");
      }
      const command = commandSchema.parse(JSON.parse(text));
      let result;
      if (command.action === "status")
        result = { queues: jobs.counts(), schedules: jobs.scheduleDeliveries() };
      else if (command.action === "token") {
        const now = Math.floor(Date.now() / 1000);
        const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString(
          "base64url",
        );
        const payload = Buffer.from(
          JSON.stringify({
            iss: "meltiply-selfhost",
            aud: "meltiply-operator",
            sub: command.subject,
            email: command.email,
            iat: now,
            exp: now + 900,
          }),
        ).toString("base64url");
        const signature = createHmac("sha256", secret)
          .update(`${header}.${payload}`)
          .digest("base64url");
        result = { token: `${header}.${payload}.${signature}`, expiresAt: now + 900 };
      } else if (command.action === "promote-owner") {
        const client = new pg.Client({ connectionString: systemDatabaseUrl });
        await client.connect();
        try {
          await client.query("BEGIN");
          const target = await client.query(
            `SELECT id, email, display_name, suspended_at
             FROM users WHERE lower(email) = lower($1) LIMIT 1`,
            [command.email],
          );
          const account = target.rows[0];
          if (!account) throw new Error("No account exists for that email");
          const ownerWorkspace = await client.query(
            `SELECT om.org_id AS id
             FROM org_members om
             JOIN users u ON u.id = om.user_id
             WHERE u.installation_owner
             ORDER BY om.created_at ASC, om.org_id ASC
             LIMIT 1`,
          );
          const organizationId = ownerWorkspace.rows[0]?.id;
          if (!organizationId) throw new Error("No installation owner workspace exists");
          const previousOwner = await client.query(
            "SELECT id FROM users WHERE installation_owner AND id <> $1 LIMIT 1 FOR UPDATE",
            [account.id],
          );
          const previousMembership = await client.query(
            "SELECT role FROM org_members WHERE org_id = $1 AND user_id = $2 LIMIT 1 FOR UPDATE",
            [organizationId, account.id],
          );
          const requestId = `selfhost-break-glass-${randomUUID()}`;
          const audit = (action, targetType, before, after) =>
            client.query(
              `INSERT INTO workspace_audit_entries (
                 org_id, actor_user_id, actor_email, actor_display_name,
                 action, target_type, target_id, before_state, after_state, request_id
               )
               VALUES ($1, NULL, 'selfhost-break-glass', 'Self-host break-glass',
                       $2, $3, $4, $5::jsonb, $6::jsonb, $7)`,
              [
                organizationId,
                action,
                targetType,
                account.id,
                before === undefined ? null : JSON.stringify(before),
                after === undefined ? null : JSON.stringify(after),
                requestId,
              ],
            );

          await client.query(
            `UPDATE users SET installation_owner = FALSE
             WHERE installation_owner AND id <> $1`,
            [account.id],
          );
          await client.query(
            `UPDATE users
             SET installation_owner = TRUE,
                 suspended_at = NULL,
                 suspension_reason = NULL,
                 updated_at = now()
             WHERE id = $1`,
            [account.id],
          );
          await client.query(
            `INSERT INTO org_members (org_id, user_id, role)
             VALUES ($1, $2, 'admin')
             ON CONFLICT (org_id, user_id) DO UPDATE
             SET role = 'admin', updated_at = now()`,
            [organizationId, account.id],
          );
          if (account.suspended_at !== null) {
            await audit(
              "account.reactivated",
              "member",
              { suspended_at: account.suspended_at },
              {
                suspended_at: null,
              },
            );
          }
          if (previousMembership.rows[0]?.role !== "admin") {
            await audit(
              "member.role_changed",
              "member",
              { role: previousMembership.rows[0]?.role ?? null },
              { role: "admin" },
            );
          }
          await audit(
            "installation.ownership_transferred",
            "member",
            { owner_user_id: previousOwner.rows[0]?.id ?? null },
            { owner_user_id: account.id },
          );
          await client.query("COMMIT");
          result = { promoted: account.id };
        } catch (error) {
          await client.query("ROLLBACK").catch(() => undefined);
          throw error;
        } finally {
          await client.end();
        }
      } else if (command.action === "replay")
        result = { replayed: jobs.replay(command.queue, command.limit) };
      else if (command.action === "workflow-probe-write") {
        const client = new pg.Client({ connectionString: systemDatabaseUrl });
        await client.connect();
        try {
          await client.query("BEGIN");
          await client.query(
            `INSERT INTO outbox_events
               (id, org_id, topic, aggregate_type, aggregate_id, dedupe_key, payload, state, published_at)
             VALUES ($1, $2, 'comment.reply.requested', 'comment', $1, $3, '{}'::jsonb, 'published', now())`,
            [command.id, command.organizationId, `selfhost-probe:${command.id}`],
          );
          await client.query(
            `INSERT INTO async_job_events
               (event_key, job_type, aggregate_id, org_id, aggregate_type, lease_expires_at)
             VALUES ($1, 'comment.reply.requested', $2, $3, 'comment', now() + INTERVAL '150 seconds')`,
            [`outbox:${command.id}`, command.id, command.organizationId],
          );
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK").catch(() => undefined);
          throw error;
        } finally {
          await client.end();
        }
        const response = await diagnostics.fetch("http://diagnostics/internal", {
          method: "POST",
          body: JSON.stringify(command),
        });
        if (!response.ok) throw new Error("Workflow probe preparation failed");
        result = await response.json();
      } else if (command.action === "workflow-probe-read") {
        const response = await diagnostics.fetch("http://diagnostics/internal", {
          method: "POST",
          body: JSON.stringify(command),
        });
        if (!response.ok) throw new Error("Workflow probe read failed");
        result = await response.json();
      } else if (command.action === "dlq-probe") {
        const client = new pg.Client({ connectionString: systemDatabaseUrl });
        await client.connect();
        try {
          await client.query(
            `INSERT INTO async_job_events
               (event_key, job_type, aggregate_id, org_id, aggregate_type, lease_expires_at)
             VALUES ($1, 'distribution.publish.requested', $2, $3, 'distribution',
                     now() + INTERVAL '10 minutes')`,
            [`outbox:${command.id}`, command.id, command.organizationId],
          );
        } finally {
          await client.end();
        }
        const queue = "meltiply-publish-facebook-selfhost";
        jobs.enqueue(queue, [
          {
            body: {
              type: "outbox.event",
              version: 1,
              event_id: command.id,
              aggregate_id: command.id,
              organization_id: command.organizationId,
              topic: "distribution.publish.requested",
              payload: { distribution_id: command.id, version: 1 },
            },
          },
        ]);
        jobs.db
          .prepare(
            "UPDATE jobs SET attempts = ? WHERE queue = ? AND json_extract(body, '$.event_id') = ?",
          )
          .run(queuePolicies[queue].maxRetries, queue, command.id);
        result = { prepared: true };
      } else if (command.action === "dlq-release") {
        const client = new pg.Client({ connectionString: systemDatabaseUrl });
        await client.connect();
        try {
          const released = await client.query("DELETE FROM async_job_events WHERE event_key = $1", [
            `outbox:${command.id}`,
          ]);
          result = { released: released.rowCount };
        } finally {
          await client.end();
        }
      } else {
        const queue = Object.keys(queuePolicies)[0];
        const payload = {
          type: "outbox.event",
          version: 1,
          event_id: command.id,
          aggregate_id: command.id,
          organization_id: command.id,
          topic: "selfhost.diagnostic",
          payload: {},
        };
        if (command.action === "probe-write") {
          const response = await diagnostics.fetch("http://diagnostics/internal", {
            method: "POST",
            body: JSON.stringify(command),
          });
          if (!response.ok) throw new Error("Resource preparation failed");
          result = await response.json();
          jobs.enqueue(queue, [{ body: payload, delaySeconds: 300 }]);
        } else {
          const pending = jobs.db
            .prepare(
              "SELECT id FROM jobs WHERE queue = ? AND json_extract(body, '$.event_id') = ? LIMIT 1",
            )
            .get(queue, command.id);
          if (!pending) throw new Error("Delayed queue message did not survive restart");
          const response = await diagnostics.fetch("http://diagnostics/internal", {
            method: "POST",
            body: JSON.stringify(command),
          });
          if (!response.ok) throw new Error("Resource recovery failed");
          const recovered = await response.json();
          jobs.db.prepare("DELETE FROM jobs WHERE id = ?").run(pending.id);
          result = { ...recovered, queue: "recovered" };
        }
      }
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(result));
    } catch (error) {
      response
        .writeHead(400, { "content-type": "application/json" })
        .end(
          JSON.stringify({ error: error instanceof Error ? error.message : "Operation failed" }),
        );
    }
  };
  const server = createServer((request, response) => {
    void handleCommand(request, response);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(socket, resolve);
  });
  await chmod(socket, 0o600);
  return server;
}
