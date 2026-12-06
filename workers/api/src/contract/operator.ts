import { isUuid } from "@meltiply/domain";
import { z } from "zod";

import { OPERATOR_RESOLUTIONS, type OperatorResolutionInput } from "../operator-resolution";
import { hasUnknownKey, preflight } from "./fields";
import { defineMutation } from "./operation";

const invalidResolution = "A valid distribution and JSON resolution are required.";
const safeCode = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const safeIdentifier = /^[^\u0000- \u007f]{1,512}$/;
const printableAscii = /^[\x20-\x7e]+$/;
const keyRule = "Idempotency-Key must contain 8 to 128 printable ASCII characters.";

const Resolution = z.enum(OPERATOR_RESOLUTIONS, {
  error: "resolution must be published, delivered, failed, or cancelled.",
});

const resolutionFields = z.strictObject({
  resolution: Resolution,
  confirm: z.unknown().optional(),
  reason: z.unknown().optional(),
  provider_url: z.unknown().optional(),
  provider_post_id: z.unknown().optional(),
  failure_code: z.unknown().optional(),
  retryable: z.unknown().optional(),
});

const allowedKeys = Object.keys(resolutionFields.shape);

const trimmedText = z.string().transform((value) => value.trim());
const failureCodeText = z.string().transform((value) => value.trim().toLowerCase());
const blank = z.union([z.null(), z.undefined(), z.literal("")]);

function isCanonicalHttpsUrl(value: string): boolean {
  if (value.length > 2_048 || !URL.canParse(value)) return false;
  const parsed = new URL(value);
  return (
    parsed.protocol === "https:" &&
    !parsed.username &&
    !parsed.password &&
    !parsed.search &&
    !parsed.hash &&
    parsed.toString() === value
  );
}

const canonicalUrl = z.string().refine(isCanonicalHttpsUrl);

// The evidence must fit the terminal state: published needs a Provider post, failed needs a code.
function evidenceMismatch(
  value: z.output<typeof resolutionFields>,
  providerPostId: string | null,
  providerUrl: string | null,
  failureCode: string | null,
): boolean {
  const { resolution, retryable } = value;
  return (
    (resolution === "published" && (!providerPostId || !safeIdentifier.test(providerPostId))) ||
    (resolution !== "published" && Boolean(providerPostId || providerUrl)) ||
    (resolution === "failed" && (!failureCode || !safeCode.test(failureCode))) ||
    (resolution !== "failed" && (failureCode !== null || retryable !== undefined)) ||
    (retryable !== undefined && !z.boolean().safeParse(retryable).success)
  );
}

// The fields are checked in the order the route always reported them: reason, URL, evidence.
function resolutionInput(
  value: z.output<typeof resolutionFields>,
  context: z.RefinementCtx,
): OperatorResolutionInput {
  const report = (message: string) => context.addIssue({ code: "custom", input: value, message });
  const reason = trimmedText.safeParse(value.reason).data ?? "";
  const providerUrl = blank.safeParse(value.provider_url).success
    ? null
    : canonicalUrl.safeParse(value.provider_url).data;
  const providerPostId = trimmedText.safeParse(value.provider_post_id).data ?? null;
  const failureCode = failureCodeText.safeParse(value.failure_code).data ?? null;
  if (reason.length < 8 || reason.length > 500) {
    report("reason must contain between 8 and 500 characters.");
  } else if (providerUrl === undefined) {
    report("provider_url must be a bounded canonical HTTPS URL.");
  } else if (evidenceMismatch(value, providerPostId, providerUrl, failureCode)) {
    report("The resolution evidence does not match its terminal state.");
  }
  return {
    failureCode,
    providerPostId,
    providerUrl: providerUrl ?? null,
    reason,
    resolution: value.resolution,
    retryable: value.retryable === true,
  };
}

const confirmed = z.object({ confirm: z.unknown().optional(), resolution: z.unknown().optional() });

// Phases run in the order the route always checked them: the resource and the body shape, exact
// keys, the terminal state, the confirmation naming both, then the fields and their evidence.
function resolutionBody(distributionId: string) {
  return preflight((value, report, raw) => {
    if (!isUuid(distributionId) || !raw || Array.isArray(value)) {
      report(invalidResolution);
      return;
    }
    if (hasUnknownKey(raw, allowedKeys)) {
      report("The resolution contains an unsupported field.");
      return;
    }
    const fields = confirmed.safeParse(value);
    const resolution = Resolution.safeParse(fields.data?.resolution);
    if (!resolution.success) {
      report(resolution.error.issues[0]?.message ?? invalidResolution);
    } else if (fields.data?.confirm !== `resolve ${distributionId} as ${resolution.data}`) {
      report(
        "The exact distribution resolution confirmation is required.",
        "operator_confirmation_required",
      );
    }
  }, resolutionFields.transform(resolutionInput));
}

const OperatorReconciliationReceipt = z.strictObject({
  audit_id: z.string(),
  distribution_id: z.string(),
  status: Resolution,
});

// Not in openapi.yaml: a Cloudflare Access route on the operator host, outside `/api/v1`.
export const resolveOperatorDistribution = defineMutation({
  base: "/operator/v1",
  method: "post",
  path: "/distributions/{id}/reconciliation",
  operationId: "resolveOperatorDistribution",
  summary: "Resolve a Distribution that needs operator reconciliation",
  params: z.object({ id: z.string() }),
  body: ({ id }) => resolutionBody(id),
  strictJson: {
    unsupportedMedia: "Operator mutations require application/json.",
    invalid: { code: "invalid_operator_resolution", message: "A JSON object is required." },
    key: z.string().min(8, keyRule).max(128, keyRule).regex(printableAscii, keyRule),
  },
  status: 200,
  success: {
    description: "The resolved Distribution and its audit record.",
    schema: OperatorReconciliationReceipt,
  },
  errors: [400, 403, 415],
});
