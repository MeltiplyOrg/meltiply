import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import { ProviderHttpClient } from "../src/http";
import { tiktokErrorDiagnosis } from "../src/tiktok/responses";
import { failureOf } from "./support";

const ORIGIN = "https://api.provider.example";
const AUTH_CODES: readonly string[] = [
  "access_token_invalid",
  "scope_not_authorized",
  "scope_permission_missed",
  "token_not_authorized",
];
const KEYWORD_FRAGMENTS: readonly string[] = [
  "rate_limit",
  "active_user_cap",
  "too_many_posts",
  "quota",
  "internal",
  "server",
];

function namedStatus(code: string): number {
  if (AUTH_CODES.includes(code)) return 401;
  if (code.includes("rate_limit")) return 429;
  if (
    code.includes("active_user_cap") ||
    code.includes("too_many_posts") ||
    code.includes("quota")
  ) {
    return 507;
  }
  if (code.includes("internal") || code.includes("server")) return 503;
  return 400;
}

function oracleStatus(code: string, httpStatus: number): number {
  const named = namedStatus(code);
  return named === 400 ? (httpStatus === 403 ? 400 : httpStatus) : named;
}

const validCode = fc.stringMatching(/^[a-z0-9][a-z0-9._-]{0,79}$/);
const keywordCode = fc
  .tuple(
    fc.stringMatching(/^[a-z0-9][a-z0-9._-]{0,10}$/),
    fc.constantFrom(...KEYWORD_FRAGMENTS),
    fc.stringMatching(/^[a-z0-9._-]{0,10}$/),
  )
  .map(([prefix, fragment, suffix]) => `${prefix}_${fragment}_${suffix}`);
const codeArbitrary = fc.oneof(
  validCode,
  validCode.map((code) => code.toUpperCase()),
  keywordCode,
  fc.constantFrom(...AUTH_CODES, "ok", "OK", "Ok"),
);
const plainCode = validCode.filter((code) => namedStatus(code) === 400 && code !== "ok");
const httpStatus = fc.integer({ min: 400, max: 599 });

function clientAnswering(status: number, code: string): ProviderHttpClient {
  return new ProviderHttpClient({
    allowedOrigins: [ORIGIN],
    fetch: () =>
      Promise.resolve(
        new Response(JSON.stringify({ error: { code, message: "m" } }), {
          headers: { "Content-Type": "application/json" },
          status,
        }),
      ),
  });
}

describe("TikTok error classification properties", () => {
  it("diagnosis follows the error-code oracle for any status and code", () => {
    fc.assert(
      fc.property(httpStatus, codeArbitrary, (status, code) => {
        const lower = code.trim().toLowerCase();
        const diagnosis = tiktokErrorDiagnosis(status, { error: { code, message: "m" } });
        expect(diagnosis).toEqual(
          lower === "ok"
            ? undefined
            : { code: `tiktok_${lower}`, status: oracleStatus(lower, status) },
        );
      }),
      { numRuns: 300, seed: 20261209 },
    );
  });

  it("a TikTok refusal on HTTP 403 is never reported as expired auth", async () => {
    await fc.assert(
      fc.asyncProperty(plainCode, fc.boolean(), async (code, sideEffectPossible) => {
        const failure = await failureOf(
          clientAnswering(403, code).request(
            { operationId: "op", requestId: "req" },
            {
              classifyErrorBody: tiktokErrorDiagnosis,
              method: "GET",
              ...(sideEffectPossible ? { sideEffectPossible: true } : {}),
              url: `${ORIGIN}/items`,
            },
          ),
        );
        expect(failure).toMatchObject({
          classification: "deterministic",
          code: `tiktok_${code}`,
        });
      }),
      { numRuns: 150, seed: 20261209 },
    );
  });

  it("408 and 5xx (except 507) stay uncertain whatever the error code says", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.constant(408),
          fc.integer({ min: 500, max: 506 }),
          fc.integer({ min: 508, max: 599 }),
        ),
        codeArbitrary,
        async (status, code) => {
          const failure = await failureOf(
            clientAnswering(status, code).request(
              { operationId: "op", requestId: "req" },
              {
                classifyErrorBody: tiktokErrorDiagnosis,
                method: "GET",
                url: `${ORIGIN}/items`,
              },
            ),
          );
          expect(failure).toMatchObject({
            classification: status === 408 ? "timeout" : "transient",
          });
        },
      ),
      { numRuns: 150, seed: 20261209 },
    );
  });

  it("507 is quota even when the error code does not name quota", async () => {
    const failure = await failureOf(
      clientAnswering(507, "some_plain_code").request(
        { operationId: "op", requestId: "req" },
        {
          classifyErrorBody: tiktokErrorDiagnosis,
          method: "GET",
          url: `${ORIGIN}/items`,
        },
      ),
    );
    expect(failure).toMatchObject({ classification: "quota" });
  });

  it("arbitrary bodies never throw and only yield well-formed diagnoses", () => {
    fc.assert(
      fc.property(
        httpStatus,
        fc.oneof(fc.jsonValue(), fc.string({ maxLength: 200 }), fc.anything({ maxDepth: 2 })),
        (status, body) => {
          for (const candidate of [body, { error: body }, { error: { code: body } }]) {
            const diagnosis = tiktokErrorDiagnosis(status, candidate);
            if (diagnosis === undefined) continue;
            expect(diagnosis.code).toMatch(/^tiktok_[a-z0-9][a-z0-9._-]{0,79}$/);
            expect(Number.isInteger(diagnosis.status)).toBe(true);
            expect(diagnosis.status).toBeGreaterThanOrEqual(400);
            expect(diagnosis.status).toBeLessThanOrEqual(599);
          }
        },
      ),
      { numRuns: 300, seed: 20261209 },
    );
  });
});
