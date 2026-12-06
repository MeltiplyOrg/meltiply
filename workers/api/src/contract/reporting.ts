import { isPlatform, PROVIDER_FAILURE_CLASSES } from "@meltiply/domain";
import {
  DIAGNOSTIC_CATEGORIES,
  DISCOVERY_SOURCES,
  OPERATION_CATEGORIES,
} from "@meltiply/reporting";
import { z } from "zod";

import { defineMutation, defineQuery, noInput, type RouteFamily } from "./operation";
import { Platform } from "./platforms";

const ReportingCategoryStatus = z
  .strictObject({
    requested: z.boolean().meta({ description: "The Installation Owner's stored choice." }),
    effective: z
      .boolean()
      .meta({ description: "Whether an outbound report may be sent right now." }),
    reason: z
      .enum([
        "enabled",
        "not_requested",
        "destination_unavailable",
        "operator_disabled",
        "preference_unavailable",
      ])
      .meta({ description: "Why the category is or is not effective." }),
    decision_at: z
      .string()
      .nullable()
      .meta({ format: "date-time", description: "When the stored choice was last changed." }),
    interval_started_at: z.string().nullable().meta({
      format: "date-time",
      description: "Start of the interval this category counts activity over.",
    }),
  })
  .meta({ id: "ReportingCategoryStatus" });

const ReportingPolicy = z
  .strictObject({
    disclosure_version: z.int().min(1),
    destination_configured: z
      .boolean()
      .meta({ description: "Whether this deployment has a usable reporting destination." }),
    operator_forced_off: z
      .boolean()
      .meta({ description: "Whether the deployment override disables reporting outright." }),
    owner_can_change: z
      .boolean()
      .meta({ description: "True only for the current Installation Owner." }),
    installation_reporting_id: z.string().nullable().meta({
      format: "uuid",
      description:
        "Pseudonymous installation identifier, created on the first opt-in.\nReports linked by it are pseudonymous, not completely anonymous.\n",
    }),
    categories: z.strictObject({
      usage: z.lazy(() => ReportingCategoryStatus),
      diagnostics: z.lazy(() => ReportingCategoryStatus),
    }),
  })
  .meta({ id: "ReportingPolicy" });

const ReportingPreferencesUpdate = z
  .strictObject({
    usage: z.boolean({ error: "usage must be a boolean." }),
    diagnostics: z.boolean({ error: "diagnostics must be a boolean." }),
  })
  .meta({ id: "ReportingPreferencesUpdate" });

const DiscoverySource = z
  .enum(DISCOVERY_SOURCES, { error: "discovery_source must be one of the documented values." })
  .meta({
    id: "DiscoverySource",
    description: "Fixed discovery-source enumeration; there is no free-text answer.",
  });

const FeedbackSubmission = z
  .strictObject({ discovery_source: DiscoverySource })
  .meta({ id: "FeedbackSubmission" });

const ReportingFeedback = z
  .strictObject({
    shared: z.boolean(),
    discovery_source: z.lazy(() => DiscoverySource).nullable(),
    submitted_at: z.string().nullable().meta({ format: "date-time" }),
    delivery_status: z.enum(["not_shared", "not_recorded", "pending", "delivered"]).meta({
      description:
        "`not_shared` means no answer was ever submitted, `not_recorded`\nmeans a local choice was saved without sharing, `pending` means the\nreport is queued, and `delivered` means the destination accepted it.\n",
    }),
  })
  .meta({ id: "ReportingFeedback" });

const DiagnosticCategory = z
  .enum(DIAGNOSTIC_CATEGORIES, {
    error: "category must be one of the documented diagnostic categories.",
  })
  .meta({
    id: "DiagnosticCategory",
    description:
      "Fixed diagnostic class. `provider_failure` marks an expected Provider\ncondition the adapter already classified — a normal recoverable outcome\nsuch as an expired authorization or a rate limit — and is kept separate\nfrom unexpected application exceptions so expected conditions cannot hide\ndefects in Error Tracking. Every other value is an unexpected failure.\n",
  });

const ProviderFailureClass = z
  .enum(PROVIDER_FAILURE_CLASSES, {
    error: "provider_failure_class must be one of the documented Provider classes.",
  })
  .meta({
    id: "ProviderFailureClass",
    description:
      "Canonical Provider failure classification, as the adapter records it.\nOnly meaningful with `category: provider_failure`, where it is the\ncountable fact behind the condition; no Provider message, status text or\nresponse body is ever reported.\n",
  });

const OperationCategory = z
  .enum(OPERATION_CATEGORIES, {
    error: "operation must be one of the documented operation categories.",
  })
  .meta({ id: "OperationCategory" });

const platformRule = "platform must be a supported Platform.";

// The documented Platform component, reported with the message this route has always used.
const diagnosticPlatform = z.preprocess((raw, context) => {
  if (raw === undefined || isPlatform(raw)) return raw;
  context.addIssue({ code: "custom", input: raw, message: platformRule });
  return undefined;
}, Platform.optional());

// Anything but a string is ignored: the server substitutes its own default.
function stringOrIgnored(description: string) {
  return z
    .preprocess((raw) => z.string().safeParse(raw).data, z.string().optional())
    .meta({ description, type: "string" });
}

const DiagnosticReportSubmission = z
  .strictObject({
    category: DiagnosticCategory,
    operation: OperationCategory,
    platform: diagnosticPlatform,
    provider_failure_class: ProviderFailureClass.optional(),
    error_name: stringOrIgnored(
      "Error type name; sanitized to a plain identifier. A value that is not a string\nis replaced with `Error`.\n",
    ),
    error_stack: stringOrIgnored(
      "Raw stack text. Only allowlisted application frames survive\nsanitization; messages, URLs, query strings and identifiers are\ndropped before transport. A value that is not a string is ignored.\n",
    ),
  })
  .meta({ id: "DiagnosticReportSubmission" });

const DiagnosticReportReceipt = z
  .strictObject({ accepted: z.boolean(), reason: z.enum(["queued", "category_disabled"]) })
  .meta({ id: "DiagnosticReportReceipt" });

export const getReportingPolicy = defineQuery({
  method: "get",
  path: "/installation/reporting",
  operationId: "getReportingPolicy",
  summary: "Read installation improvement-reporting policy",
  description:
    "Returns the Owner's requested choices and the effective outbound status\nof each category, the disclosure version, and whether the deployment can\ntransmit at all. Every active member may read this, so the Owner's\nchoices and the effective policy stay visible to the whole team.\n",
  params: noInput,
  query: noInput,
  status: 200,
  success: { description: "Member-readable reporting policy.", schema: ReportingPolicy },
  errors: [401, 403],
});

export const updateReportingPreferences = defineMutation({
  method: "put",
  path: "/installation/reporting",
  operationId: "updateReportingPreferences",
  summary: "Change installation improvement-reporting choices",
  description:
    "Sets the two independent reporting choices. Only the current\nInstallation Owner may change them, and authority follows ownership\ntransfer. Withdrawing a category discards its unsent reports; enabling\nit again starts a new reporting interval. The response reports the\nrequested and effective status of each category, so a deployment\noverride or a missing destination is never presented as working\nreporting.\n",
  params: noInput,
  body: ReportingPreferencesUpdate,
  blankBody: true,
  idempotencyParameter: "ReportingIdempotencyKey",
  status: 200,
  success: { description: "Updated policy with effective status.", schema: ReportingPolicy },
  errors: [400, 401, 403, 409, 429],
});

export const getReportingFeedback = defineQuery({
  method: "get",
  path: "/installation/reporting/feedback",
  operationId: "getReportingFeedback",
  summary: "Read the one-time discovery-source answer",
  description:
    "Returns the recorded discovery-source answer and its honest delivery\nstate: not shared, locally recorded, queued, or confirmed delivered.\nOwner only.\n",
  params: noInput,
  query: noInput,
  status: 200,
  success: { description: "Attribution state.", schema: ReportingFeedback },
  errors: [401, 403],
});

export const submitReportingFeedback = defineMutation({
  method: "post",
  path: "/installation/reporting/feedback",
  operationId: "submitReportingFeedback",
  summary: "Share the one-time discovery-source answer",
  description:
    'Shares one answer from the fixed discovery-source enumeration through an\nexplicit action. The answer carries its own random response identity and\nnever enables either reporting category. Skipping, or answering\n"prefer not to say", shares nothing. A retry reuses the recorded logical\nidentity instead of creating a second response.\n',
  params: noInput,
  body: FeedbackSubmission,
  blankBody: true,
  idempotencyParameter: "ReportingIdempotencyKey",
  status: 200,
  success: {
    description: "Attribution state, including delivery status.",
    schema: ReportingFeedback,
  },
  errors: [400, 401, 403, 409, 429],
});

export const ingestDiagnosticReport = defineMutation({
  method: "post",
  path: "/installation/reporting/diagnostics",
  operationId: "ingestDiagnosticReport",
  summary: "Submit a sanitized diagnostic report",
  description:
    "Accepts an authenticated application failure for diagnostic reporting.\nThe receiving server re-checks persisted diagnostics consent before any\nthird-party transmission, so a browser-provided flag is never authority.\nThe report is saved locally and delivered best-effort; the response says\nwhether it was queued, not that the destination received it.\n",
  params: noInput,
  body: DiagnosticReportSubmission,
  blankBody: true,
  keyless: true,
  status: 202,
  success: { description: "Ingestion decision.", schema: DiagnosticReportReceipt },
  errors: [400, 401, 403],
});

export const reportingRoutes: RouteFamily = {
  tag: "Installation",
  prefix: "/installation/reporting",
  pathParameters: {},
  operations: [
    getReportingPolicy,
    updateReportingPreferences,
    getReportingFeedback,
    submitReportingFeedback,
    ingestDiagnosticReport,
  ],
};
