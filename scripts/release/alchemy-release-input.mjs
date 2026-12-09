import { z } from "zod";

import { readJsonFile } from "./release-guard.mjs";

export const rolloutPercentages = Object.freeze([5, 25, 50, 100]);
const shaPattern = /^[0-9a-f]{40}$/;
const neonIdPattern = /^[a-z0-9-]{1,60}$/;

const httpsOrigin = z.string().refine((value) => {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}, "must be a credential-free HTTPS origin");

const releaseInputSchema = z
  .object({
    adopt_existing: z.boolean().optional().default(false),
    app_url: httpsOrigin,
    deployment_mode: z.enum(["bootstrap", "update"]),
    environment: z.enum(["staging", "production"]),
    git_sha: z.string().regex(shaPattern),
    neon_branch_id: z.string().regex(neonIdPattern),
    neon_project_id: z.string().regex(neonIdPattern),
    release_id: z.string().min(1),
    restore_point_expires_at: z.string().refine((value) => Number.isFinite(Date.parse(value))),
    schema_version: z.literal(2),
  })
  .strict()
  .superRefine((input, context) => {
    if (input.release_id !== `${input.environment}-${input.git_sha.slice(0, 12)}`) {
      context.addIssue({
        code: "custom",
        message: "release_id must match environment and the first 12 characters of git_sha",
        path: ["release_id"],
      });
    }
  });

const parseReleaseInput = (input, label) => {
  const result = releaseInputSchema.safeParse(input);
  if (!result.success) {
    const issue = result.error.issues[0];
    const location = issue?.path.join(".") || "input";
    throw new TypeError(`${label} ${location}: ${issue?.message ?? "invalid input"}`);
  }
  return Object.freeze(result.data);
};

export function validateAlchemyReleaseInput({ environment, gitSha, percentage }) {
  const parsed = z
    .object({
      environment: z.enum(["staging", "production"]),
      gitSha: z.string().regex(shaPattern),
      percentage: z.literal(5).or(z.literal(25)).or(z.literal(50)).or(z.literal(100)),
    })
    .strict()
    .safeParse({ environment, gitSha, percentage });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const location = issue?.path.join(".") || "input";
    throw new TypeError(`${location}: ${issue?.message ?? "release rollout input is invalid"}`);
  }
  return Object.freeze(parsed.data);
}

export function validateAlchemyReleaseSpec(input) {
  return parseReleaseInput(input, "Alchemy release input");
}

export function buildAlchemyReleaseInput({
  adoptExisting = false,
  appUrl,
  deploymentMode,
  environment,
  gitSha,
  neonBranchId,
  neonProjectId,
  now = () => Date.now(),
}) {
  return validateAlchemyReleaseSpec({
    adopt_existing: adoptExisting,
    app_url: appUrl,
    deployment_mode: deploymentMode,
    environment,
    git_sha: gitSha,
    neon_branch_id: neonBranchId,
    neon_project_id: neonProjectId,
    release_id: `${environment}-${gitSha.slice(0, 12)}`,
    restore_point_expires_at: new Date(now() + 14 * 24 * 60 * 60 * 1000).toISOString(),
    schema_version: 2,
  });
}

export async function loadAlchemyReleaseSpec(inputPath) {
  return validateAlchemyReleaseSpec(await readJsonFile(inputPath, "Alchemy release input"));
}

export function buildAlchemyReleaseSteps(input) {
  const release = validateAlchemyReleaseInput(input);
  const suffix = release.percentage === 100 ? "full" : `p${release.percentage}`;
  return Object.freeze([
    Object.freeze({ name: "migrate-expand", required: true }),
    Object.freeze({
      name: `alchemy-deploy-${suffix}`,
      percentage: release.percentage,
      required: true,
    }),
    Object.freeze({ name: `smoke-${suffix}`, percentage: release.percentage, required: true }),
  ]);
}
