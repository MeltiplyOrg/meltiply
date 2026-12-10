import { z } from "zod";

import type { DatabaseBinding } from "./bindings";
import { lazySystemPoolFor } from "./database-module";
import { clonedJsonRecord } from "./request-json";

export async function recordBootstrapIntent(
  database: DatabaseBinding,
  email: string,
  workspaceName: string | undefined,
): Promise<void> {
  if (!email) return;
  const pool = await lazySystemPoolFor(database);
  await pool.query(
    `INSERT INTO installation_bootstrap_intent (email, workspace_name)
     VALUES ($1, $2)
     ON CONFLICT (email) DO UPDATE
       SET workspace_name = COALESCE(EXCLUDED.workspace_name, installation_bootstrap_intent.workspace_name)`,
    [email.toLowerCase(), workspaceName ?? null],
  );
}

export async function discardBootstrapIntent(
  database: DatabaseBinding,
  email: string,
): Promise<void> {
  if (!email) return;
  const pool = await lazySystemPoolFor(database);
  await pool.query(
    "DELETE FROM installation_bootstrap_intent WHERE email = $1 AND auth_user_id IS NULL",
    [email.toLowerCase()],
  );
}

export async function bindBootstrapIntent(
  database: DatabaseBinding,
  email: string,
  authUserId: string,
): Promise<void> {
  if (!email) return;
  const pool = await lazySystemPoolFor(database);
  await pool.query("UPDATE installation_bootstrap_intent SET auth_user_id = $2 WHERE email = $1", [
    email.toLowerCase(),
    authUserId,
  ]);
}

export async function recordBootstrap(
  database: DatabaseBinding,
  authUserId: string | undefined,
  workspaceName: string | undefined,
): Promise<boolean> {
  if (!authUserId) return false;
  const pool = await lazySystemPoolFor(database);
  await pool.query(
    `INSERT INTO installation_bootstrap (auth_user_id, workspace_name)
     VALUES ($1, $2)
     ON CONFLICT (auth_user_id) DO UPDATE
       SET workspace_name = COALESCE(EXCLUDED.workspace_name, installation_bootstrap.workspace_name)`,
    [authUserId, workspaceName ?? null],
  );
  return true;
}

export async function withoutWorkspaceName(request: Request): Promise<Request> {
  const body = await clonedJsonRecord(request);
  if (!body || !("workspace_name" in body)) return request;
  const { workspace_name: _ignored, ...rest } = body;
  const headers = new Headers(request.headers);
  headers.delete("Content-Length");
  return new Request(request.url, { body: JSON.stringify(rest), headers, method: request.method });
}

const signedUpUserSchema = z.object({ user: z.object({ id: z.string() }) });

export async function signedUpSubject(response: Response): Promise<string | undefined> {
  if (!response.ok) return undefined;
  const parsed = signedUpUserSchema.safeParse(await clonedJsonRecord(response));
  return parsed.success ? parsed.data.user.id : undefined;
}
