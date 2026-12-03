const recoveryWindowDays = 2;

export function replyInstanceId(eventId) {
  return `reply-${eventId}`;
}

export async function recoverWorkflowInstances(client, diagnostics) {
  const events = await client.query(
    `SELECT id FROM outbox_events
     WHERE topic = 'comment.reply.requested'
       AND created_at > now() - ($1 * INTERVAL '1 day')`,
    [recoveryWindowDays],
  );
  const instanceIds = events.rows.map((row) => replyInstanceId(row.id));
  if (!instanceIds.length) return { recovered: 0, instances: [] };
  const response = await diagnostics.fetch("http://diagnostics/internal", {
    method: "POST",
    body: JSON.stringify({ action: "workflow-recover", instanceIds }),
  });
  if (!response.ok) throw new Error("Workflow recovery failed");
  return response.json();
}
