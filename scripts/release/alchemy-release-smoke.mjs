import { z } from "zod";

import { writeEvidence } from "./release-guard.mjs";
import { readBoundedJsonResponse } from "./release-http.mjs";
import { validateAlchemyReleaseInput } from "./alchemy-release-input.mjs";

const maximumResponseBytes = 8 * 1024;
const shaPattern = /^[0-9a-f]{40}$/;
const healthSchema = z
  .object({
    contract_version: z.string().min(1),
    environment: z.enum(["staging", "production"]),
    status: z.literal("ok"),
    version: z.string().regex(shaPattern),
  })
  .strict();

const pauseDefault = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

// Only this deliberate mismatch fast-fails. Fetch TypeErrors (ENOTFOUND/TLS
// on a fresh hostname) carry a `cause` and must retry while DNS/cert settle.
class HealthEnvironmentMismatchError extends Error {}

export async function smokeAlchemyRelease({
  fetchImpl = fetch,
  outDir,
  pause = pauseDefault,
  percentage,
  spec,
}) {
  validateAlchemyReleaseInput({ environment: spec.environment, gitSha: spec.git_sha, percentage });
  let lastError;
  // 30 attempts at 2s intervals (plus per-request time) leaves room for a
  // freshly attached custom domain's DNS record and certificate to settle
  // on a first install, where the hostname did not resolve before deploy.
  for (let attempt = 1; attempt <= 30; attempt += 1) {
    try {
      const response = await fetchImpl(new URL(`${spec.app_url}/api/v1/health`), {
        headers: { Accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`API health request failed with status ${response.status}`);
      const body = healthSchema.parse(
        await readBoundedJsonResponse(response, maximumResponseBytes, "API health response"),
      );
      if (body.environment !== spec.environment) {
        throw new HealthEnvironmentMismatchError(
          "API health response is not the expected release environment",
        );
      }
      if (percentage === 100 && body.version !== spec.git_sha) {
        throw new Error("100% rollout does not serve the release commit");
      }
      const evidence = {
        attempts: attempt,
        environment: body.environment,
        git_sha: spec.git_sha,
        health: body,
        percentage,
        release_id: spec.release_id,
        schema_version: 2,
        status: "passed",
      };
      await writeEvidence(outDir, `alchemy-smoke-${percentage}.json`, evidence);
      return evidence;
    } catch (error) {
      lastError = error;
      if (error instanceof HealthEnvironmentMismatchError || error instanceof z.ZodError) {
        throw error;
      }
      if (attempt < 30) await pause(2_000);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("API health smoke did not pass");
}
