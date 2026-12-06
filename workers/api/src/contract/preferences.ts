import { z } from "zod";

import { closedObject, hasUnknownKey, preflight, unknownField, type RawObject } from "./fields";
import { defineMutation, defineQuery, noInput, type RouteFamily } from "./operation";

const templateRule = "Signature template fields are invalid.";
const templatesRule = "signature_templates must be an array of at most 10 templates.";
const choicesRule = "Notification choices must include booleans and a recipient array.";
const emailRule = "Notification email must be an object.";
const entriesRule = "Notification events and channels are required.";
const templateDescription =
  "One reusable signature. body may use {brand_profile}, {platform}, and\n{channel}; the composer resolves them against the actual target before\nsaving the Post snapshot.\n";

const SignatureTemplate = z
  .strictObject({
    id: z.string().meta({ format: "uuid" }),
    name: z.string().min(1).max(80),
    body: z.string().min(1).max(1000),
    is_default: z.boolean(),
    position: z.int().min(0),
  })
  .meta({ id: "SignatureTemplate", description: templateDescription });

const SignatureTemplateInput = closedObject(
  z.strictObject({
    id: z.string({ error: templateRule }).meta({ format: "uuid" }),
    name: z.string({ error: templateRule }).meta({ minLength: 1, maxLength: 80 }),
    body: z.string({ error: templateRule }).meta({ minLength: 1, maxLength: 1000 }),
    is_default: z.boolean({ error: templateRule }),
    position: z.unknown().optional().meta({
      description:
        "Ignored on input: the server assigns each template's position from its\nplace in the array, so a missing, non-integer, negative, or stale value\nis accepted and replaced.\n",
    }),
  }),
  "Each signature template must be an object.",
).meta({
  id: "SignatureTemplateInput",
  description: `${templateDescription}Input form of SignatureTemplate: position is optional and ignored.\n`,
});

const EmailNotificationChannel = closedObject(
  z.strictObject({
    enabled: z.boolean({ error: choicesRule }),
    recipients: z
      .array(z.string({ error: choicesRule }).meta({ format: "email", maxLength: 254 }), {
        error: choicesRule,
      })
      .max(20, choicesRule),
  }),
  emailRule,
).meta({
  id: "EmailNotificationChannel",
  description:
    "Email delivery for enabled notification events. recipients is the\nexplicit list of addresses that receive each alert; it is not derived\nfrom the Installation Owner. A disabled channel may retain recipients\nso they survive a temporary pause.\n",
});

/** The legacy phase order: entries, exact keys, email object, email keys, then scalars. */
function notificationStructure(raw: RawObject, report: (message: string) => void): void {
  const events = raw.at("events");
  const channels = raw.at("channels");
  const email = channels?.at("email");
  if (!events || !channels) report(entriesRule);
  else if (
    hasUnknownKey(events, ["publication_failed", "channel_disconnected"]) ||
    hasUnknownKey(channels, ["email"])
  ) {
    report(unknownField);
  } else if (!email) report(emailRule);
  else if (hasUnknownKey(email, ["enabled", "recipients"])) report(unknownField);
}

const NotificationPreferences = closedObject(
  z.strictObject({
    events: closedObject(
      z.strictObject({
        publication_failed: z.boolean({ error: choicesRule }),
        channel_disconnected: z.boolean({ error: choicesRule }),
      }),
      entriesRule,
    ),
    channels: closedObject(z.strictObject({ email: EmailNotificationChannel }), entriesRule),
  }),
  "notifications must be an object.",
  notificationStructure,
).meta({ id: "NotificationPreferences" });

const PublishingPreferences = z
  .strictObject({
    timezone: z.string().max(100).nullable(),
    signature_templates: z.array(SignatureTemplate).max(10),
    notifications: NotificationPreferences,
    email_available: z.boolean(),
    updated_at: z.string().meta({ format: "date-time" }),
  })
  .meta({
    id: "PublishingPreferences",
    description:
      "Persistent Workspace preferences. timezone null means the browser's\ntimezone remains in effect. email_available is false when the\ninstallation has no working mail sender, and clients must not offer to\nenable that channel.\n",
  });

const timezone = z
  .string({ error: "timezone must be a string or null." })
  .refine((value) => value.length >= 1 && value.length <= 100, "timezone is invalid.")
  .meta({ maxLength: 100 })
  .nullable();

const signatureTemplates = preflight(
  (value, report) => {
    const list = z.array(z.unknown()).safeParse(value);
    if (list.success && list.data.length > 10) report(templatesRule);
  },
  z.array(SignatureTemplateInput, { error: templatesRule }).max(10, templatesRule),
);

const PublishingPreferencesUpdate = z
  .strictObject({
    timezone,
    signature_templates: signatureTemplates,
    notifications: NotificationPreferences,
  })
  .meta({ id: "PublishingPreferencesUpdate" });

export type PublishingPreferencesBody = z.output<typeof PublishingPreferencesUpdate>;

export const getPublishingPreferences = defineQuery({
  method: "get",
  path: "/publishing-preferences",
  operationId: "getPublishingPreferences",
  summary: "Read owner publishing preferences",
  description:
    "Returns the Workspace's persistent publishing timezone, reusable\nsignature templates, and notification choices. An untouched Workspace\nreturns a null timezone, no templates, both notification events\ndisabled, and an empty email recipient list. `email_available` reports\nwhether the installation can actually deliver mail; clients must not\noffer a channel when it is false.\n",
  params: noInput,
  query: noInput,
  status: 200,
  success: { description: "Current publishing preferences.", schema: PublishingPreferences },
  errors: [401],
});

export const updatePublishingPreferences = defineMutation({
  method: "put",
  path: "/publishing-preferences",
  operationId: "updatePublishingPreferences",
  summary: "Replace owner publishing preferences",
  description:
    "Atomically replaces the complete timezone, signature template list, and\nnotification choices. A template list carries the full desired order,\nso create, edit, reorder, delete, and default selection are one\nreplacement. An enabled email channel requires at least one valid\nrecipient. Changing the display timezone never rewrites a stored\nSchedule instant. Requires the workspace admin role.\n",
  params: noInput,
  body: PublishingPreferencesUpdate,
  status: 200,
  success: { description: "Preferences replaced.", schema: PublishingPreferences },
  responseHeaders: { "Idempotency-Replayed": "IdempotencyReplayed" },
  errors: [400, 401, 403, 422],
});

export const preferencesRoutes: RouteFamily = {
  tag: "Publishing",
  prefix: "/publishing-preferences",
  pathParameters: {},
  operations: [getPublishingPreferences, updatePublishingPreferences],
};
