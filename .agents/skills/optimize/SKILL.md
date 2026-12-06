---
name: optimize
description: Use when improving performance, scalability, tail latency (p99), throughput, memory usage, or efficiency—or fixing scaling bottlenecks such as N+1 queries, chatty I/O, missing indexes or caching, unbounded fan-out/concurrency, or overload risks. Start by defining target metrics, measuring comprehensively, attributing bottlenecks across the call path, and macro-optimizing before micro-optimizing.
allowed-tools: bash, read, write, grep, agentgrep, batch, todo
disable-model-invocation: true
---

# Optimize

Use this skill when the task is about making a system faster, lighter, more scalable, or otherwise more efficient.

## Core principle

To optimize properly, you must know:

1. **What metrics you are chasing**
2. **What your real bottlenecks are**

Do not optimize blindly.

## 1. Define the target metrics first

Before changing code, make sure you have the right measurements.

- Identify the exact metrics that matter: latency (**p50/p95/p99**, not just average—fan-out amplifies tail latency), throughput, error rate, saturation, memory, CPU, I/O, startup/compile time, database queries per request, queue depth, cache hit rate, token usage, cost.
- Frame demand, failure, and capacity with the **four golden signals**: latency (including p99), traffic, errors, and saturation.
- Measure **comprehensively**, not just a convenient subset, and reproduce with a **production-representative workload** (data volume, cardinality, concurrency, and read/write mix—a toy dataset hides bad query plans and N+1s).
- Prefer measurements that are fast to run so you can iterate quickly.
- If possible, create repeatable benchmarks, regression budgets, or scripts so improvements are verifiable.

## 2. Get full bottleneck attribution

You should have strong attribution for what each part of the system is doing.

- Follow the full call path across layers (caller → service → database/downstream), not just the obviously slow function.
- Name the operation and its expected scale (QPS, payload size, fan-out, data volume), count the I/O (queries, remote calls, serialization passes, bytes over the wire, round trips per request), and check capacity limits (connection pools, queue depth, memory, open sockets, file descriptors, concurrency).
- Apply Amdahl's law: find the dominant cost first and check whether a change can move it.
- Instrument the system so you can see where time and resources go. Prefer both:
  - **Ad hoc inspection** for quick debugging
  - **Logged or traced measurements** for later analysis and comparison

If you can analyze runs after the fact with logs or traces, that is often much more powerful than relying only on live inspection.

## 3. Use static analysis and scaling inspection

Not every optimization problem needs runtime profiling first. Often, code inspection reveals the issue. Check the changed or target call path for:

- **Algorithmic & structural cost:** wrong asymptotic complexity, wrong algorithm or data structure, unnecessary repeated work, work in the wrong layer, or inefficient control flow.
- **N+1 and chatty I/O:** queries or remote calls inside loops (especially bulk endpoints issuing one query per item), lazy loading, or serial awaits for independent work.
- **Unbounded work:** unbounded fan-out or concurrency, loading whole result sets, deep offset pagination, or oversized payloads.
- **Database cost:** missing or misused indexes, sequential scans, over-fetching, per-row writes in bulk requests, write amplification, long transactions, lock contention, connection churn, or hot partitions.
- **Repeated cost:** expensive reads or computations that are reused and could be cached, materialized, or precomputed (weighing invalidation, staleness, and stampede risk).
- **Overload and tail latency:** missing timeouts, retries without backoff/jitter or a retry budget, missing circuit breakers/bulkheads/load shedding, synchronous work that belongs on a queue, and fan-out that amplifies p99.

Make sure your asymptotics, I/O shape, and scaling bounds are right before tuning small details. When diagnosing or fixing issues in data access, caching, API payloads, concurrency/overload, distributed architecture, or runtime resources—or checking for false optimizations—read [`SCALING.md`](SCALING.md) for the full pattern checklist, trade-offs, and pitfalls.

## 4. Macro-optimize before micro-optimizing

Prioritize the largest wins first.

- Remove whole classes of work before making existing work slightly cheaper.
- Prefer approach-level changes over micro-optimizations: set-based or batch queries, joins, eager loading, request-scoped batch loaders (chunking large `IN` lists), bounded concurrency, indexes verified with `EXPLAIN (ANALYZE, BUFFERS)`, cursor pagination and field projections, streaming, caching/materialization with explicit invalidation, queues with backpressure, and better algorithms or data structures.
- Rank candidates by **impact × confidence ÷ effort**; separate findings proven by the code path or measurement from hypotheses that need verification first.
- State what each change spends: consistency, freshness, memory, write cost, or complexity.
- Avoid **false optimizations** (see [`SCALING.md`](SCALING.md)): caching mutable data without an invalidation or versioning strategy, replacing an N+1 with unbounded `Promise.all`, over-indexing without measuring write cost, giant lock-holding transactions, hiding an N+1 behind a cache, or denormalizing/sharding before fixing queries and indexes.
- If you are very far from the expected metrics, spend more time on macro-optimization.

Micro-optimizations matter most after the major inefficiencies are already addressed.

## 5. Report what changed and what it bought

End every optimization pass with a short report. One line per change, largest win first:

```text
<file:symbol> — <change> → <metric before → after> (<mechanism>; cost: <trade-off>)
```

- **Change**: the before → after shape, not "made it faster".
- **Metric**: measured before → after, with the workload that produced it.
- **Mechanism**: why the cost moved (N queries → 1, full scan → index, serial → batched).
- **Cost**: what the change spends — staleness, memory, complexity, weaker guarantees.
- **Not applied**: changes you skipped, ranked by expected impact, marked *measured* or *hypothesis*.

Keep it to a handful of lines. No prose narrative; detail goes in the diff or commit body. (For diagnostic-only findings or unapplied scaling hypotheses, [`SCALING.md`](SCALING.md) also defines a structured finding format.)

## Recommended workflow

1. Define success metrics (including p99, traffic, errors, saturation where relevant).
2. Reproduce the current baseline on a production-representative workload.
3. Add measurement and attribution across the full call path if missing.
4. Identify the top bottleneck (name the operation, expected scale, and mechanism).
5. Check algorithmic, data-access, and architectural scaling issues (consult [`SCALING.md`](SCALING.md)).
6. Apply the highest-leverage macro fix first, accounting for trade-offs.
7. Re-measure and check for correctness or tail-latency regressions.
8. Report the changes and their measured effect (see 5).
9. Repeat until the target is met or trade-offs stop being worth it.

## Guardrails

- Do not claim an optimization without before/after evidence.
- Every reported improvement names the change that produced it: location, before/after shape, mechanism, trade-off, and measured effect. An unexplained delta is not an optimization.
- Do not treat a benchmark on a toy dataset as proof of production scaling.
- Be careful not to optimize the wrong metric (such as p50 when the SLO is p99).
- Watch for regressions in correctness, reliability, maintainability, and security.
- Prefer changes that are measurable, explainable, and reversible.
