import { readFileSync } from "node:fs";

import { describe, expect, it } from "vite-plus/test";

import type { DistributionStatus } from "@meltiply/domain";

// Exhaustive model check of the distribution lifecycle and publish
// idempotency, transcribed from the production SQL/Effect code.
// Coverage record, source map, and rerun instructions:
// docs/distribution-state-machine-verification.md
type Phase = "pending" | "inFlight" | "settled";

// Exhaustive Record: adding a status to the contract enum breaks this
// compile until the model is updated. Mirrors distributionPhase.
const phase = {
  awaiting_provider: "inFlight",
  cancel_requested: "inFlight",
  cancelled: "settled",
  delivered: "settled",
  failed: "settled",
  needs_reconciliation: "inFlight",
  processing: "inFlight",
  published: "settled",
  queued: "pending",
  scheduled: "pending",
} satisfies Record<DistributionStatus, Phase>;

const STATUSES = Object.keys(phase) as DistributionStatus[];

type OutcomeStatus =
  | "awaiting_provider"
  | "delivered"
  | "failed"
  | "needs_reconciliation"
  | "published";

interface Edge {
  from: DistributionStatus;
  to: DistributionStatus;
  via: string;
}

function publishOutcomeEdges(): Edge[] {
  // updatePublishDistributionOutcome: allowed from processing,
  // cancel_requested, needs_reconciliation. Status CASE: published and
  // delivered outcomes win from every allowed state; otherwise only a
  // processing row adopts the outcome status.
  const edges: Edge[] = [];
  const allowed: DistributionStatus[] = ["processing", "cancel_requested", "needs_reconciliation"];
  const outcomes: OutcomeStatus[] = [
    "awaiting_provider",
    "delivered",
    "failed",
    "needs_reconciliation",
    "published",
  ];
  for (const from of allowed) {
    for (const outcome of outcomes) {
      let to: DistributionStatus;
      if (outcome === "published") to = "published";
      else if (outcome === "delivered") to = "delivered";
      else if (from === "processing") to = outcome;
      else to = from;
      edges.push({ from, to, via: `publishOutcome:${outcome}` });
    }
  }
  return edges;
}

function reconciliationOutcomeEdges(): Edge[] {
  // updateReconciliationDistributionOutcome: allowed from
  // awaiting_provider, needs_reconciliation, cancel_requested. Status
  // CASE: delivered wins; cancel_requested is sticky; else outcome wins.
  const edges: Edge[] = [];
  const allowed: DistributionStatus[] = [
    "awaiting_provider",
    "needs_reconciliation",
    "cancel_requested",
  ];
  const outcomes: OutcomeStatus[] = [
    "awaiting_provider",
    "delivered",
    "failed",
    "needs_reconciliation",
    "published",
  ];
  for (const from of allowed) {
    for (const outcome of outcomes) {
      let to: DistributionStatus;
      if (outcome === "delivered") to = "delivered";
      else if (from === "cancel_requested") to = from;
      else to = outcome;
      edges.push({ from, to, via: `reconcileOutcome:${outcome}` });
    }
  }
  return edges;
}

function lifecycleEdges(): Edge[] {
  const edges: Edge[] = [...publishOutcomeEdges(), ...reconciliationOutcomeEdges()];
  // Cancel outcome: cancel_requested -> cancelled | needs_reconciliation.
  edges.push({ from: "cancel_requested", to: "cancelled", via: "cancelOutcome:cancelled" });
  edges.push({
    from: "cancel_requested",
    to: "needs_reconciliation",
    via: "cancelOutcome:needs_reconciliation",
  });
  // Due sweep (due-work transitionAssignments): scheduled/failed ->
  // queued; stale processing -> needs_reconciliation.
  edges.push({ from: "scheduled", to: "queued", via: "dueSweep" });
  edges.push({ from: "failed", to: "queued", via: "dueSweep:retryable" });
  edges.push({ from: "processing", to: "needs_reconciliation", via: "dueSweep:stale" });
  // Manual retry (distribution-service retryDistribution): failed -> queued.
  edges.push({ from: "failed", to: "queued", via: "manualRetry" });
  // Prepare (markDistributionAttempt publish): queued -> processing, and
  // scheduled-due -> processing (dueScheduledPublish in prepare).
  edges.push({ from: "queued", to: "processing", via: "preparePublish" });
  edges.push({ from: "scheduled", to: "processing", via: "preparePublish:dueScheduled" });
  // Cancel request (distribution-service cancelDistribution): settled is
  // rejected with 409 (no edge); inFlight -> cancel_requested;
  // pending -> cancelled.
  for (const status of STATUSES) {
    if (phase[status] === "inFlight") {
      edges.push({ from: status, to: "cancel_requested", via: "cancelRequest:inFlight" });
    } else if (phase[status] === "pending") {
      edges.push({ from: status, to: "cancelled", via: "cancelRequest:pending" });
    }
  }
  // Broadcast progression (broadcast-repository markPublishedFromRead,
  // called by broadcast-service on a provider read that returns a post
  // id): WHERE status IN ('delivered', 'published'), so delivered
  // advances to published and published rewrites itself. The broadcast
  // end path (completeEnd) writes published/delivered with no SQL
  // status guard, relying on the live-broadcast caller precondition;
  // modeled here only for the delivered source it produces in practice.
  edges.push({ from: "delivered", to: "published", via: "broadcastRead:published" });
  edges.push({ from: "delivered", to: "published", via: "broadcastEnd:published" });
  edges.push({ from: "published", to: "published", via: "broadcastRead:published" });
  // User reschedule (post-service reschedulePendingDistributionsEffect):
  // cancelled -> scheduled|queued, restricted by the actionable
  // selection to never-attempted rows (provider_owned = false: no
  // attempts, no provider operations, hence no publish intent can
  // exist). User-initiated only; automation has no such edge.
  edges.push({ from: "cancelled", to: "scheduled", via: "userReschedule:neverAttempted" });
  edges.push({ from: "cancelled", to: "queued", via: "userReschedule:neverAttempted" });
  // Operator reconciliation (operator-reconciliation.ts status guard +
  // operator-resolution.ts OPERATOR_RESOLUTIONS): awaiting_provider and
  // needs_reconciliation can be resolved to cancelled (with cancellation
  // evidence). The delivered/failed/published resolution endpoints are
  // already covered by the reconciliation outcome edges above.
  edges.push({
    from: "awaiting_provider",
    to: "cancelled",
    via: "operatorReconciliation:cancelled",
  });
  edges.push({
    from: "needs_reconciliation",
    to: "cancelled",
    via: "operatorReconciliation:cancelled",
  });
  // Unavailable media at prepare (failUnavailableDistributionMedia):
  // queued|scheduled -> failed when selected attachments are gone.
  edges.push({ from: "queued", to: "failed", via: "preparePublish:mediaUnavailable" });
  edges.push({ from: "scheduled", to: "failed", via: "preparePublish:mediaUnavailable" });
  // Intent conflict at prepare (markDistributionOutcomeAmbiguous; SQL
  // guard is any status not in delivered/published/cancelled, and the
  // prepare call site reaches it from queued/scheduled rows):
  // queued|scheduled -> needs_reconciliation.
  edges.push({ from: "queued", to: "needs_reconciliation", via: "preparePublish:intentAmbiguous" });
  edges.push({
    from: "scheduled",
    to: "needs_reconciliation",
    via: "preparePublish:intentAmbiguous",
  });
  return edges;
}

const EDGES = lifecycleEdges();

function reachableFrom(start: DistributionStatus): Set<DistributionStatus> {
  const seen = new Set<DistributionStatus>([start]);
  const queue: DistributionStatus[] = [start];
  while (queue.length > 0) {
    const current = queue.shift() as DistributionStatus;
    for (const edge of EDGES) {
      if (edge.from === current && !seen.has(edge.to)) {
        seen.add(edge.to);
        queue.push(edge.to);
      }
    }
  }
  return seen;
}

describe("distribution status machine", () => {
  it("covers every contract status", () => {
    expect([...STATUSES].sort()).toEqual(
      [
        "awaiting_provider",
        "cancel_requested",
        "cancelled",
        "delivered",
        "failed",
        "needs_reconciliation",
        "processing",
        "published",
        "queued",
        "scheduled",
      ].sort(),
    );
  });

  it("published is terminal (broadcast-read self-rewrite aside); delivered only advances to published; failed only retries to queued", () => {
    // Published reaches only itself: the sole outgoing edge is the
    // broadcast-read self-rewrite (WHERE status IN
    // ('delivered', 'published')).
    expect([...reachableFrom("published")]).toEqual(["published"]);
    // Delivered is not terminal: a broadcast read/end confirming a post
    // id advances it to published. That is its only way out.
    const deliveredExits = EDGES.filter((edge) => edge.from === "delivered");
    expect(deliveredExits.length).toBeGreaterThan(0);
    expect(deliveredExits.every((edge) => edge.to === "published")).toBe(true);
    const failedEdges = EDGES.filter((edge) => edge.from === "failed");
    expect(failedEdges.length).toBeGreaterThan(0);
    expect(failedEdges.every((edge) => edge.to === "queued")).toBe(true);
  });

  it("automation cannot resurrect cancelled; only a user reschedule of a never-attempted row re-queues it", () => {
    const exits = EDGES.filter((edge) => edge.from === "cancelled");
    expect(exits.length).toBeGreaterThan(0);
    // Every exit from cancelled is the user-reschedule edge, whose
    // production precondition is provider_owned = false (no attempts,
    // no provider operations, hence no publish intent can exist), so
    // the fresh event cannot duplicate a publish. No automation edge
    // leaves cancelled.
    expect(exits.every((edge) => edge.via.startsWith("userReschedule"))).toBe(true);
    expect(exits.map((edge) => edge.to).sort()).toEqual(["queued", "scheduled"]);
    // From pending, cancel still lands directly on cancelled.
    expect(reachableFrom("scheduled").has("cancelled")).toBe(true);
  });

  it("every status can reach a settled state", () => {
    const settled = STATUSES.filter((status) => phase[status] === "settled");
    for (const status of STATUSES) {
      const reachable = reachableFrom(status);
      expect(
        settled.some((candidate) => reachable.has(candidate)),
        `${status} must reach a settled state`,
      ).toBe(true);
    }
  });

  it("cancel_requested reaches published only via a published provider outcome", () => {
    // Documented race, not a bug: the provider really published before
    // the cancel landed, so the publish outcome (provider evidence wins)
    // settles the row as published instead of cancelled.
    const intoPublished = EDGES.filter(
      (edge) => edge.from === "cancel_requested" && edge.to === "published",
    );
    expect(intoPublished).toEqual([
      { from: "cancel_requested", to: "published", via: "publishOutcome:published" },
    ]);
    // Cancel never sends a row back into the work queue.
    expect(EDGES.some((edge) => edge.from === "cancel_requested" && edge.to === "queued")).toBe(
      false,
    );
    expect(EDGES.some((edge) => edge.from === "cancel_requested" && edge.to === "processing")).toBe(
      false,
    );
  });

  it("stale processing always has the needs_reconciliation exit", () => {
    expect(EDGES).toContainEqual({
      from: "processing",
      to: "needs_reconciliation",
      via: "dueSweep:stale",
    });
    // needs_reconciliation is not absorbing: outcomes can settle it.
    const exits = EDGES.filter((edge) => edge.from === "needs_reconciliation").map(
      (edge) => edge.to,
    );
    expect(exits).toContain("published");
    expect(exits).toContain("failed");
  });

  it("the due sweep only emits publish events from scheduled/failed rows", () => {
    // due-work topicExpression: awaiting_provider / needs_reconciliation /
    // processing rows emit distribution.reconcile.requested; the publish
    // topic is for the scheduled/failed (else) branch. The CASE fragments
    // transcribed here are anchored against due-work.ts source in the
    // source-sync suite below, so a production CASE change fails there.
    const sweepTopic = (from: DistributionStatus): string | null => {
      if (
        from === "awaiting_provider" ||
        from === "needs_reconciliation" ||
        from === "processing"
      ) {
        return "distribution.reconcile.requested";
      }
      if (from === "scheduled" || from === "failed") {
        return "distribution.publish.requested";
      }
      return null;
    };
    const publishTopicStatuses = STATUSES.filter(
      (status) => sweepTopic(status) === "distribution.publish.requested",
    ).sort();
    expect(publishTopicStatuses).toEqual(["failed", "scheduled"]);
    expect(sweepTopic("processing")).toBe("distribution.reconcile.requested");
    expect(sweepTopic("scheduled")).toBe("distribution.publish.requested");
  });
});

// Publish idempotency machine: lease claim + prepare guard + crash windows.
// One distribution, one outbox event redelivered up to 3 times, lease
// expiry, and a stale-processing sweep. Transitions mirror prepare():
// claim lease (job-lease.ts), lock + status guard + intent insert +
// markDistributionAttempt (distribution.ts prepare), then provider call
// and outcome write as separate crash points. A user-rescheduled
// never-attempted cancelled row enters this machine at the same start
// state (queued, no intent) under a fresh outbox event, so the same
// at-most-once proof covers its first publish.

type Lease = "none" | "active" | "expired" | "settled";
type DistState = "queued" | "processing" | "needs_reconciliation" | "published";

interface PublishState {
  deliveriesLeft: number;
  dist: DistState;
  intent: boolean;
  lease: Lease;
  publishes: number;
}

interface PublishOptions {
  // Mutation switches used only to prove the checker can fail. The real
  // code layers all three guards (lease, intent, status); removing any
  // single one still holds because the others block the duplicate, which
  // the tests below pin explicitly. Removing the prepare pair (intent +
  // status) after lease expiry, or every guard, exposes the duplicate.
  guardIntent: boolean;
  guardLease: boolean;
  guardStatus: boolean;
}

function publishNext(
  state: PublishState,
  options: PublishOptions,
): { state: PublishState; via: string }[] {
  const results: { state: PublishState; via: string }[] = [];
  const step = (next: PublishState, via: string) => results.push({ state: next, via });

  // Lease expiry (claimJobLease only reclaims processing+expired).
  if (state.lease === "active") {
    step({ ...state, lease: "expired" }, "leaseExpire");
  }
  // Stale-processing sweep (due-work): processing -> needs_reconciliation.
  if (state.dist === "processing") {
    step({ ...state, dist: "needs_reconciliation" }, "staleSweep");
  }
  // Reconciliation outcome can settle an ambiguous row.
  if (state.dist === "needs_reconciliation") {
    step({ ...state, dist: "published", lease: "settled" }, "reconcileOutcome:published");
  }
  if (state.deliveriesLeft <= 0) return results;

  const afterDelivery = { ...state, deliveriesLeft: state.deliveriesLeft - 1 };
  // Lease gate (claimJobLease): active unexpired lease defers; settled skips.
  if (
    options.guardLease &&
    (afterDelivery.lease === "active" || afterDelivery.lease === "settled")
  ) {
    step(afterDelivery, "deliver:deferredOrSkipped");
    return results;
  }
  // Lease claimed (none or expired). Prepare guard branches:
  if (options.guardIntent && afterDelivery.intent) {
    // Intent exists: markDistributionOutcomeAmbiguous + reconcile arm.
    step(
      { ...afterDelivery, dist: "needs_reconciliation", lease: "settled" },
      "deliver:intentAmbiguous",
    );
    return results;
  }
  if (options.guardStatus && afterDelivery.dist !== "queued") {
    // Status guard: publish prepare requires queued (or scheduled-due);
    // anything else finishes the lease as skipped without a provider call.
    step({ ...afterDelivery, lease: "settled" }, "deliver:statusGuardSkipped");
    return results;
  }
  // Prepare succeeds: intent created, row marked processing, provider call.
  const prepared: PublishState = {
    ...afterDelivery,
    dist: "processing",
    intent: true,
    lease: "active",
  };
  step(prepared, "deliver:preparedCrashBeforeProvider");
  step({ ...prepared, publishes: prepared.publishes + 1 }, "deliver:providerOkCrashBeforeOutcome");
  step(
    { ...prepared, dist: "published", lease: "settled", publishes: prepared.publishes + 1 },
    "deliver:providerOkOutcomeWritten",
  );
  return results;
}

function findDuplicatePublish(options: PublishOptions): string[] | null {
  const start: PublishState = {
    deliveriesLeft: 3,
    dist: "queued",
    intent: false,
    lease: "none",
    publishes: 0,
  };
  const key = (state: PublishState) =>
    `${state.dist}|${state.lease}|${String(state.intent)}|${state.publishes}|${state.deliveriesLeft}`;
  const visited = new Map<string, string[]>([[key(start), []]]);
  const queue: { path: string[]; state: PublishState }[] = [{ path: [], state: start }];
  while (queue.length > 0) {
    const { path: trail, state } = queue.shift() as { path: string[]; state: PublishState };
    if (state.publishes > 1) return trail;
    if (trail.length > 12) continue;
    for (const { state: next, via } of publishNext(state, options)) {
      const nextKey = key(next);
      if (!visited.has(nextKey)) {
        visited.set(nextKey, [...trail, via]);
        queue.push({ path: [...trail, via], state: next });
      }
    }
  }
  return null;
}

describe("model sync with the guarded code paths", () => {
  // Drift guard, not behavior coverage: if one of these fragments
  // disappears, a guard the model relies on was removed or rewritten and
  // the model must be re-checked before this suite can pass again.
  // Anchored coverage: outcome-SQL allowed-status arrays, the lease
  // claim conflict clause (failed, or processing + expired) plus its
  // fallback select, the prepare status guard and intent-ambiguous
  // call, the due-work topic/transition CASEs, the unavailable-media
  // and intent-ambiguous SQL guards, and (in workers/api) the broadcast
  // delivered->published guard, the user-reschedule cancelled guard and
  // actionable selection, the operator-reconciliation status guard and
  // resolution list, and the cancel/retry writes. Not anchored:
  // broadcast completeEnd (its precondition is the live-broadcast
  // caller check, not a SQL status guard) and rate-limit parking.
  const read = (relative: string) =>
    readFileSync(new URL(`../src/${relative}`, import.meta.url), "utf8");
  const readApi = (relative: string) =>
    readFileSync(new URL(`../../api/src/${relative}`, import.meta.url), "utf8");

  it("still finds the lease, status, and intent guards in source", () => {
    const jobLease = read("job-lease.ts");
    const distribution = read("distribution.ts");
    const outcomeSql = read("distribution-outcome-sql.ts");
    const dueWork = read("due-work.ts");
    const distributionSql = read("distribution-sql.ts");
    expect(jobLease).toContain('existing[0]?.outcome === "processing"');
    // Atomic reclaim clause in the claim upsert (not just the fallback
    // select above): failed, or processing with an expired lease.
    expect(jobLease).toContain('eb("async_job_events.outcome", "=", "failed")');
    expect(jobLease).toContain('eb("async_job_events.outcome", "=", "processing")');
    expect(jobLease).toContain(
      'eb("async_job_events.lease_expires_at", "<=", eb.fn<Date>("now", []))',
    );
    expect(distribution).toContain('distribution.status !== "queued"');
    expect(distribution).toContain("markDistributionOutcomeAmbiguous(distribution.id)");
    expect(outcomeSql).toContain('["processing", "cancel_requested", "needs_reconciliation"]');
    expect(outcomeSql).toContain(
      '["awaiting_provider", "needs_reconciliation", "cancel_requested"]',
    );
    // Due-work topic CASE and transition assignments.
    expect(dueWork).toContain(
      "WHEN due.source_status IN (\n        'awaiting_provider', 'needs_reconciliation', 'processing'\n      ) THEN 'distribution.reconcile.requested'\n      ELSE 'distribution.publish.requested'",
    );
    expect(dueWork).toContain("WHEN due.source_status IN ('scheduled', 'failed') THEN 'queued'");
    expect(dueWork).toContain("WHEN due.source_status = 'processing' THEN 'needs_reconciliation'");
    // Prepare-branch SQL guards (media unavailable, intent ambiguous).
    expect(distributionSql).toContain('.where("status", "in", ["queued", "scheduled"])');
    expect(distributionSql).toContain(
      '.where("status", "not in", ["delivered", "published", "cancelled"])',
    );
  });

  it("still finds the broadcast, reschedule, operator, cancel, and retry guards in API source", () => {
    const broadcastRepository = readApi("repositories/broadcast-repository.ts");
    const postService = readApi("post-service.ts");
    const operatorReconciliation = readApi("operator-reconciliation.ts");
    const operatorResolution = readApi("operator-resolution.ts");
    const distributionService = readApi("distribution-service.ts");
    // Broadcast read: delivered -> published (published self-rewrite).
    expect(broadcastRepository).toContain("status IN ('delivered', 'published')");
    // User reschedule: cancelled rows included, gated to
    // never-attempted (not provider-owned) rows by the selection.
    expect(postService).toContain("distribution.status IN ('scheduled', 'queued', 'cancelled')");
    expect(postService).toContain('(current.status !== "cancelled" || current.provider_owned)');
    // Operator reconciliation: only awaiting/needs_reconciliation rows,
    // resolvable to cancelled/delivered/failed/published.
    expect(operatorReconciliation).toContain(
      '["awaiting_provider", "needs_reconciliation"].includes(current.status)',
    );
    expect(operatorResolution).toContain('["cancelled", "delivered", "failed", "published"]');
    // Cancel request and manual retry writes.
    expect(distributionService).toContain('[id, inFlight ? "cancel_requested" : "cancelled"]');
    expect(distributionService).toContain("status = 'failed' AND failure_retryable = true");
  });
});

describe("publish idempotency (lease + prepare guards)", () => {
  const allGuards = { guardIntent: true, guardLease: true, guardStatus: true };

  it("never publishes twice across redeliveries, crashes, and lease expiry", () => {
    expect(findDuplicatePublish(allGuards)).toBeNull();
  });

  it.each([
    ["status guard alone removed", { ...allGuards, guardStatus: false }],
    ["intent guard alone removed", { ...allGuards, guardIntent: false }],
    ["lease guard alone removed", { ...allGuards, guardLease: false }],
  ])("defense in depth: %s still prevents the duplicate", (_label, options) => {
    expect(findDuplicatePublish(options)).toBeNull();
  });

  it.each([
    [
      "intent + status prepare guards removed",
      { guardIntent: false, guardLease: true, guardStatus: false },
    ],
    ["every guard removed", { guardIntent: false, guardLease: false, guardStatus: false }],
  ])("checker finds the duplicate when %s (mutation)", (_label, options) => {
    const counterexample = findDuplicatePublish(options);
    expect(counterexample).not.toBeNull();
    expect(counterexample?.length).toBeGreaterThan(0);
  });
});
