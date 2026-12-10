import { Client } from "pg";

const [connectionString, action] = process.argv.slice(2);
if (!connectionString || !action) {
  throw new Error("usage: onboarding-db.mjs CONNECTION_STRING resume|complete");
}

const client = new Client({ connectionString });
await client.connect();
try {
  if (action === "resume") {
    await client.query(
      `INSERT INTO installation_onboarding (org_id, workspace_name, workspace_named,
                                             progress_step)
       SELECT o.id, o.name, TRUE, 'improvement'
       FROM organizations o
       JOIN org_members om ON om.org_id = o.id
       JOIN users u ON u.id = om.user_id AND u.installation_owner
       ORDER BY om.created_at ASC, o.id ASC
       LIMIT 1
       ON CONFLICT (org_id) DO UPDATE
         SET completed_at = NULL, workspace_named = TRUE,
             progress_step = 'improvement', updated_at = now()`,
    );
    await client.query("DELETE FROM reporting_pending_reports");
    await client.query("DELETE FROM reporting_attribution_responses");
    await client.query("DELETE FROM reporting_preferences");
  } else if (action === "complete") {
    await client.query(
      `UPDATE installation_onboarding SET completed_at = now(), updated_at = now()
       WHERE org_id IN (
         SELECT o.id FROM organizations o
         JOIN org_members om ON om.org_id = o.id
         JOIN users u ON u.id = om.user_id AND u.installation_owner
       )`,
    );
  } else {
    throw new Error(`unknown action: ${action}`);
  }
} finally {
  await client.end();
}
