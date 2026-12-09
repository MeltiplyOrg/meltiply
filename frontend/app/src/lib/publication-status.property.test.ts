import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import {
  comparePublicationStatusGroup,
  isCancellablePublicationStatus,
  isDeleteProtectedPublicationStatus,
  isInFlightPublicationStatus,
  publicationStatusFilterBucket,
  resolvePublicationStatus,
  summarizePublicationStatuses,
  type PublicationStatus,
} from "./publication-status";

// Bug history: #73 (`87413c1`, "unify publication statuses and action
// semantics") replaced scattered per-surface status checks with this module.
// The pre-fix helpers in posts-helpers.ts compared the raw string with
// `status in CANCELLABLE_STATUSES` / `RECORD[status] === true`: no trim or
// case normalization, and the `in` operator walks the prototype chain, so
// inputs like " Scheduled " or "constructor" were misclassified. These
// properties cover the whole input space (any string, messy known statuses,
// arbitrary lists), not just the lowercase examples in
// publication-status.test.ts. The permutation property also caught a real
// tie bug: `delivered` and `awaiting_provider` share summary rank 3, so the
// summary depended on input order; ties now break by lifecycle group.

const KNOWN_STATUSES: readonly PublicationStatus[] = [
  "draft",
  "scheduled",
  "queued",
  "processing",
  "awaiting_provider",
  "delivered",
  "published",
  "failed",
  "needs_reconciliation",
  "cancel_requested",
  "cancelled",
  "unknown",
];

const CANCELLABLE = new Set([
  "scheduled",
  "queued",
  "processing",
  "awaiting_provider",
  "needs_reconciliation",
]);
const IN_FLIGHT = new Set(["queued", "processing", "awaiting_provider", "cancel_requested"]);
const DELETE_PROTECTED = new Set([
  "processing",
  "awaiting_provider",
  "delivered",
  "published",
  "needs_reconciliation",
]);
const FILTER_BUCKET: Record<PublicationStatus, string | null> = {
  draft: "draft",
  scheduled: "scheduled",
  queued: "scheduled",
  processing: "scheduled",
  awaiting_provider: "scheduled",
  delivered: null,
  published: "published",
  failed: "failed",
  needs_reconciliation: "failed",
  cancel_requested: "scheduled",
  cancelled: null,
  unknown: null,
};

const SEED = 20261209;
const RUNS = { seed: SEED, numRuns: 1000 };

const statusInput = fc.oneof(fc.string(), fc.constant(null), fc.constant(undefined));

const messyKnownStatus = fc
  .tuple(
    fc.constantFrom(...KNOWN_STATUSES),
    fc.constantFrom(0, 1, 2),
    fc.integer({ min: 0, max: 3 }),
    fc.integer({ min: 0, max: 3 }),
  )
  .map(([status, casing, leading, trailing]) => {
    const cased =
      casing === 0 ? status.toUpperCase() : casing === 1 ? status : status.toLowerCase();
    return { raw: `${" ".repeat(leading)}${cased}${" ".repeat(trailing)}`, status };
  });

const statusList = fc.array(
  fc.oneof(
    fc.constantFrom(...KNOWN_STATUSES),
    fc.string(),
    fc.constant(null),
    fc.constant(undefined),
    messyKnownStatus.map(({ raw }) => raw),
  ),
  { maxLength: 8 },
);

function sign(value: number): number {
  return Math.sign(value);
}

describe("publication status properties (#73)", () => {
  it("resolve always returns a known status, is idempotent, and normalizes case and whitespace", () => {
    fc.assert(
      fc.property(statusInput, (raw) => {
        const resolved = resolvePublicationStatus(raw);
        expect(KNOWN_STATUSES).toContain(resolved);
        expect(resolvePublicationStatus(resolved)).toBe(resolved);
      }),
      RUNS,
    );
    fc.assert(
      fc.property(messyKnownStatus, ({ raw, status }) => {
        expect(resolvePublicationStatus(raw)).toBe(status);
      }),
      RUNS,
    );
  });

  it("every accessor agrees with the resolved status for any input string", () => {
    fc.assert(
      fc.property(fc.string(), (raw) => {
        // Includes prototype names such as "constructor" and "toString":
        // the pre-#73 `in` lookup classified those as cancellable.
        const resolved = resolvePublicationStatus(raw);
        expect(isCancellablePublicationStatus(raw)).toBe(CANCELLABLE.has(resolved));
        expect(isInFlightPublicationStatus(raw)).toBe(IN_FLIGHT.has(resolved));
        expect(isDeleteProtectedPublicationStatus(raw)).toBe(DELETE_PROTECTED.has(resolved));
        expect(publicationStatusFilterBucket(raw)).toBe(FILTER_BUCKET[resolved]);
      }),
      RUNS,
    );
    fc.assert(
      fc.property(messyKnownStatus, ({ raw, status }) => {
        expect(isCancellablePublicationStatus(raw)).toBe(CANCELLABLE.has(status));
        expect(isDeleteProtectedPublicationStatus(raw)).toBe(DELETE_PROTECTED.has(status));
        expect(isInFlightPublicationStatus(raw)).toBe(IN_FLIGHT.has(status));
        expect(publicationStatusFilterBucket(raw)).toBe(FILTER_BUCKET[status]);
      }),
      RUNS,
    );
  });

  it("in-flight work is never terminal and never cancellable-after-terminal", () => {
    fc.assert(
      fc.property(fc.string(), (raw) => {
        const resolved = resolvePublicationStatus(raw);
        const inFlight = isInFlightPublicationStatus(raw);
        expect(
          !inFlight ||
            (publicationStatusFilterBucket(raw) === "scheduled" &&
              !["published", "delivered", "failed", "cancelled", "draft"].includes(resolved)),
        ).toBe(true);
        const deliveredTerminal = resolved === "published" || resolved === "delivered";
        expect(
          !deliveredTerminal ||
            (!inFlight &&
              !isCancellablePublicationStatus(raw) &&
              isDeleteProtectedPublicationStatus(raw)),
        ).toBe(true);
      }),
      RUNS,
    );
  });

  it("summarize returns a resolved known status drawn from the known inputs, or unknown/fallback", () => {
    fc.assert(
      fc.property(statusList, fc.string(), (statuses, fallback) => {
        const summary = summarizePublicationStatuses(statuses, fallback);
        expect(KNOWN_STATUSES).toContain(summary);
        const knownPresent: PublicationStatus[] = statuses.flatMap((status) => {
          const resolved = resolvePublicationStatus(status);
          return resolved === "unknown" ? [] : [resolved];
        });
        const fromExpectedSource =
          knownPresent.length > 0
            ? knownPresent.includes(summary)
            : statuses.length > 0
              ? summary === "unknown"
              : summary === resolvePublicationStatus(fallback);
        expect(fromExpectedSource).toBe(true);
      }),
      RUNS,
    );
  });

  it("summarize does not depend on input order", () => {
    fc.assert(
      fc.property(statusList, (statuses) => {
        const expected = summarizePublicationStatuses(statuses);
        expect(summarizePublicationStatuses([...statuses].reverse())).toBe(expected);
        const rotated = statuses.length > 1 ? [...statuses.slice(1), statuses[0]] : statuses;
        expect(summarizePublicationStatuses(rotated)).toBe(expected);
      }),
      RUNS,
    );
  });

  it("group comparison is finite, antisymmetric, zero on equal groups, and sorts unknown last", () => {
    fc.assert(
      fc.property(statusInput, statusInput, (a, b) => {
        const forward = comparePublicationStatusGroup(a, b);
        expect(Number.isFinite(forward)).toBe(true);
        expect(sign(forward) + sign(comparePublicationStatusGroup(b, a))).toBe(0);
        expect(comparePublicationStatusGroup(a, a)).toBe(0);
        const unknownSortsLast =
          resolvePublicationStatus(a) !== "unknown" ||
          resolvePublicationStatus(b) === "unknown" ||
          forward > 0;
        expect(unknownSortsLast).toBe(true);
      }),
      RUNS,
    );
    expect(comparePublicationStatusGroup("delivered", "published")).toBe(0);
    expect(comparePublicationStatusGroup(" Published ", "DELIVERED")).toBe(0);
  });
});
