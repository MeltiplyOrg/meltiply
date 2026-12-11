const recoveryWindowDays = 2;

export function replyInstanceId(eventId) {
  return `reply-${eventId}`;
}

export function assetInstanceId(eventId) {
  return `asset-${eventId}`;
}

export async function recoverWorkflowInstances(client, diagnostics) {
  const events = await client.query(
    `SELECT id, topic FROM outbox_events
     WHERE topic IN ('comment.reply.requested', 'asset.processing.requested')
       AND created_at > now() - ($1 * INTERVAL '1 day')`,
    [recoveryWindowDays],
  );
  const instanceIds = events.rows.map((row) =>
    row.topic === "asset.processing.requested" ? assetInstanceId(row.id) : replyInstanceId(row.id),
  );
  let recovered = 0;
  const instances = [];
  for (let start = 0; start < instanceIds.length; start += 500) {
    try {
      const response = await diagnostics.fetch("http://diagnostics/internal", {
        method: "POST",
        body: JSON.stringify({
          action: "workflow-recover",
          instanceIds: instanceIds.slice(start, start + 500),
        }),
      });
      if (!response.ok) throw new Error(`Diagnostics returned HTTP ${response.status}`);
      const batch = await response.json();
      instances.push(...batch.instances);
      recovered += batch.recovered;
    } catch (cause) {
      return { recovered, instances, error: `Workflow recovery batch failed: ${String(cause)}` };
    }
  }
  return { recovered, instances };
}
