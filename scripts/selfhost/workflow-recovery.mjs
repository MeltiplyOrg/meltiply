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
  let recovered = 0;
  const instances = [];
  for (let start = 0; start < instanceIds.length; start += 500) {
    const response = await diagnostics.fetch("http://diagnostics/internal", {
      method: "POST",
      body: JSON.stringify({
        action: "workflow-recover",
        instanceIds: instanceIds.slice(start, start + 500),
      }),
    });
    if (!response.ok) throw new Error("Workflow recovery failed");
    const batch = await response.json();
    recovered += batch.recovered;
    instances.push(...batch.instances);
  }
  return { recovered, instances };
}
