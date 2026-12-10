import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import {
  nextDelaySeconds,
  QUEUE_RETRY_POLICY,
  REPLY_RECONCILIATION_RETRY_POLICY,
  USAGE_RECONCILIATION_RETRY_POLICY,
  type RetryPolicy,
} from "../src/retry-policy";

const optionalInt = (min: number, max: number): fc.Arbitrary<number | undefined> =>
  fc
    .integer({ min: min - 1, max })
    .map<number | undefined>((value) => (value < min ? undefined : value));

const policyArbitrary: fc.Arbitrary<RetryPolicy> = fc.record({
  attemptBase: fc.constantFrom(0 as const, 1 as const),
  baseSeconds: fc.integer({ min: 1, max: 3_600 }),
  clampBeforeJitter: fc.option(fc.boolean(), { nil: undefined }),
  jitter: fc.constantFrom("none" as const, "quarter" as const),
  maxAttempts: optionalInt(1, 20),
  maxExponent: optionalInt(0, 12),
  maxSeconds: fc.integer({ min: 1, max: 86_400 }),
});
const nonePolicyArbitrary: fc.Arbitrary<RetryPolicy> = policyArbitrary.map((policy) => ({
  ...policy,
  jitter: "none" as const,
}));
const quarterPolicyArbitrary: fc.Arbitrary<RetryPolicy> = policyArbitrary.map((policy) => ({
  ...policy,
  jitter: "quarter" as const,
}));
const attemptArbitrary = fc.integer({ min: -5, max: 60 });
const retryAfterArbitrary = fc.option(fc.integer({ min: 0, max: 100_000 }), {
  nil: undefined,
});
const sampleArbitrary = fc.oneof(
  fc.double({ max: 1, min: 0, noNaN: true }),
  fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, 2),
);

function rawDelay(policy: RetryPolicy, attempt: number): number {
  const rawExponent = Math.max(0, attempt - policy.attemptBase);
  const exponent =
    policy.maxExponent !== undefined ? Math.min(rawExponent, policy.maxExponent) : rawExponent;
  return policy.baseSeconds * 2 ** exponent;
}

function oracle(
  policy: RetryPolicy,
  attempt: number,
  retryAfterSeconds: number | undefined,
  sample: number,
): number | null {
  if (policy.maxAttempts !== undefined && attempt >= policy.maxAttempts) return null;
  const raw = rawDelay(policy, attempt);
  if (policy.jitter === "none") {
    return Math.min(policy.maxSeconds, Math.max(raw, retryAfterSeconds ?? 0));
  }
  const factor = Number.isFinite(sample) ? 0.75 + Math.min(1, Math.max(0, sample)) * 0.25 : 0.875;
  const baseForJitter = policy.clampBeforeJitter ? Math.min(policy.maxSeconds, raw) : raw;
  const scaled = Math.ceil(baseForJitter * factor);
  return Math.min(policy.maxSeconds, Math.max(1, scaled, retryAfterSeconds ?? 0));
}

describe("nextDelaySeconds properties", () => {
  it("stops at maxAttempts and otherwise stays within bounds", () => {
    fc.assert(
      fc.property(
        policyArbitrary,
        attemptArbitrary,
        retryAfterArbitrary,
        (policy, attempt, retryAfterSeconds) => {
          const delay = nextDelaySeconds(policy, attempt, { random: () => 0.5, retryAfterSeconds });
          const exhausted = policy.maxAttempts !== undefined && attempt >= policy.maxAttempts;
          const failures: string[] = [];
          if (exhausted && delay !== null) failures.push(`expected null, got ${delay}`);
          if (!exhausted && delay === null) failures.push("expected a delay, got null");
          if (delay !== null && !Number.isInteger(delay)) failures.push(`non-integer ${delay}`);
          if (delay !== null && delay < 0) failures.push(`negative ${delay}`);
          if (delay !== null && delay > policy.maxSeconds) {
            failures.push(`${delay} exceeds maxSeconds ${policy.maxSeconds}`);
          }
          if (delay !== null && policy.jitter === "quarter" && delay < 1) {
            failures.push(`quarter-jitter delay under 1: ${delay}`);
          }
          if (
            delay !== null &&
            retryAfterSeconds !== undefined &&
            delay < Math.min(policy.maxSeconds, retryAfterSeconds)
          ) {
            failures.push(`${delay} under retry-after floor ${retryAfterSeconds}`);
          }
          expect(failures).toEqual([]);
        },
      ),
      { numRuns: 300, seed: 20261209 },
    );
  });

  it("matches the no-jitter oracle exactly", () => {
    fc.assert(
      fc.property(
        nonePolicyArbitrary,
        attemptArbitrary,
        retryAfterArbitrary,
        (policy, attempt, retryAfterSeconds) => {
          expect(nextDelaySeconds(policy, attempt, { retryAfterSeconds })).toBe(
            oracle(policy, attempt, retryAfterSeconds, 0.5),
          );
        },
      ),
      { numRuns: 300, seed: 20261209 },
    );
  });

  it("matches the quarter-jitter oracle for any random sample", () => {
    fc.assert(
      fc.property(
        quarterPolicyArbitrary,
        attemptArbitrary,
        retryAfterArbitrary,
        sampleArbitrary,
        (policy, attempt, retryAfterSeconds, sample) => {
          expect(
            nextDelaySeconds(policy, attempt, { random: () => sample, retryAfterSeconds }),
          ).toBe(oracle(policy, attempt, retryAfterSeconds, sample));
        },
      ),
      { numRuns: 300, seed: 20261209 },
    );
  });

  it("never decreases as attempts grow without jitter", () => {
    fc.assert(
      fc.property(nonePolicyArbitrary, fc.integer({ min: 0, max: 40 }), (policy, attempt) => {
        const current = nextDelaySeconds(policy, attempt);
        const next = nextDelaySeconds(policy, attempt + 1);
        const holds = current === null ? next === null : next === null || next >= current;
        expect(holds, `attempt=${attempt} current=${current} next=${next}`).toBe(true);
      }),
      { numRuns: 300, seed: 20261209 },
    );
  });

  it("keeps the shipped policies bounded and non-decreasing", () => {
    const policies = [
      QUEUE_RETRY_POLICY,
      REPLY_RECONCILIATION_RETRY_POLICY,
      USAGE_RECONCILIATION_RETRY_POLICY,
    ];
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 40 }), (attempt) => {
        const failures: string[] = [];
        for (const policy of policies) {
          const current = nextDelaySeconds(policy, attempt);
          const next = nextDelaySeconds(policy, attempt + 1);
          if (current === null) failures.push(`null at attempt ${attempt}`);
          if (current !== null && current > policy.maxSeconds) {
            failures.push(`${current} exceeds maxSeconds ${policy.maxSeconds} at ${attempt}`);
          }
          if (current !== null && next !== null && next < current) {
            failures.push(`decreased ${current} -> ${next} at ${attempt}`);
          }
        }
        expect(failures).toEqual([]);
      }),
      { numRuns: 200, seed: 20261209 },
    );
  });
});
