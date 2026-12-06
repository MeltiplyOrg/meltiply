import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { getPublishingPreferences } from "../src/contract/preferences";
import { createPublishingPreferencesApiService } from "../src/publishing-preferences-service";
import type { PublishingPreferencesApiService } from "../src/publishing-preferences-service";
import {
  FakePublishingPreferencesRepository,
  FakePublishingPreferencesStore,
} from "../src/repositories/fake-publishing-preferences-repository";
import { fakeEnv } from "../test-support/fakes";
import {
  envelope,
  noKey,
  organizationId,
  recorderOf,
  type RequestBody,
  send,
  unexpected,
  unknownField,
  type Role,
} from "../test-support/http";

const recording = recorderOf<PublishingPreferencesApiService>();

const NOW = new Date("2026-02-01T00:00:00.000Z");
const first = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const second = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const path = "/api/v1/publishing-preferences";
const mailEnvironment = fakeEnv({
  ALLOWED_ORIGINS: "http://localhost:3000",
  APP_URL: "http://localhost:3000",
  ENVIRONMENT: "test",
  MAIL: { send: () => Promise.resolve({ messageId: "sent" }) },
  MAIL_FROM_ADDRESS: "notifications@meltiply.test",
});

const quiet = {
  channels: { email: { enabled: false, recipients: [] as string[] } },
  events: { channel_disconnected: false, publication_failed: false },
};
const template = { body: "From {channel}", id: first, is_default: true, name: "Main", position: 0 };
const valid = { notifications: quiet, signature_templates: [template], timezone: "Europe/Paris" };

const invalid = (message: string) => envelope("validation_error", message);
const unprocessable = (message: string) => envelope("validation_error", message);

function stored() {
  const store = new FakePublishingPreferencesStore(() => NOW);
  for (const role of ["admin", "editor", "viewer"] satisfies Role[]) {
    store.members.push({ organizationId, role, subject: role });
  }
  const service = createPublishingPreferencesApiService({
    repository: () => new FakePublishingPreferencesRepository(store),
  });
  return { dependencies: { publishingPreferencesService: service }, store };
}

function unreached() {
  return {
    publishingPreferencesService: { get: unexpected, replace: unexpected },
  };
}

async function put(body: RequestBody, key: string | null = "key-1") {
  return send({ body, dependencies: unreached(), key, method: "PUT", path });
}

const choices = "Notification choices must include booleans and a recipient array.";
const templateFields = "Signature template fields are invalid.";
const eventsRequired = "Notification events and channels are required.";

describe("Publishing preferences HTTP contract", () => {
  describe("getPublishingPreferences", () => {
    it("returns the untouched defaults and reports whether mail can be sent", async () => {
      const { dependencies } = stored();
      const plain = await send({ dependencies, path });
      const mail = await send({ dependencies, environment: mailEnvironment, path });
      expect(JSON.parse(plain.text)).toEqual({
        email_available: false,
        notifications: quiet,
        signature_templates: [],
        timezone: null,
        updated_at: "1970-01-01T00:00:00.000Z",
      });
      expect(JSON.parse(mail.text).email_available).toBe(true);
    });

    it("lets every Workspace role read the preferences", async () => {
      const { dependencies } = stored();
      const statuses = await Promise.all(
        (["admin", "editor", "viewer"] satisfies Role[]).map(
          async (role) => (await send({ dependencies, path, role })).status,
        ),
      );
      expect(statuses).toEqual([200, 200, 200]);
    });
  });

  describe("updatePublishingPreferences", () => {
    it("trims, reindexes, lowercases, and deduplicates before saving", async () => {
      const { dependencies, store } = stored();
      const response = await send({
        body: {
          notifications: {
            ...quiet,
            channels: {
              email: {
                enabled: false,
                recipients: [" A@Example.com ", "a@example.com", "b@example.com"],
              },
            },
          },
          signature_templates: [
            {
              body: " Hello {platform} ",
              id: second.toUpperCase(),
              is_default: false,
              name: " Second ",
              position: 9,
            },
            { body: "Hi", id: first, is_default: true, name: "First", position: -4.5 },
            {
              body: "Bye",
              id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
              is_default: false,
              name: "Third",
              position: "last",
            },
            {
              body: "Ok",
              id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
              is_default: false,
              name: "Fourth",
            },
          ],
          timezone: "Europe/Paris",
        },
        dependencies,
        method: "PUT",
        path,
      });
      expect(response.status).toBe(200);
      const saved = getPublishingPreferences.success.schema.parse(JSON.parse(response.text));
      expect(
        saved.signature_templates.map((item) => [item.id, item.name, item.body, item.position]),
      ).toEqual([
        [second, "Second", "Hello {platform}", 0],
        [first, "First", "Hi", 1],
        ["cccccccc-cccc-4ccc-8ccc-cccccccccccc", "Third", "Bye", 2],
        ["dddddddd-dddd-4ddd-8ddd-dddddddddddd", "Fourth", "Ok", 3],
      ]);
      expect(saved.notifications.channels.email.recipients).toEqual([
        "a@example.com",
        "b@example.com",
      ]);
      expect(store.preferences.get(organizationId)?.timezone).toBe("Europe/Paris");
    });

    it("accepts a null timezone and no templates", async () => {
      const { dependencies } = stored();
      const response = await send({
        body: { notifications: quiet, signature_templates: [], timezone: null },
        dependencies,
        method: "PUT",
        path,
      });
      expect([response.status, JSON.parse(response.text).timezone]).toEqual([200, null]);
    });

    it("persists email delivery when the installation can send mail", async () => {
      const { dependencies } = stored();
      const notifications = {
        ...quiet,
        channels: { email: { enabled: true, recipients: ["ops@example.com"] } },
      };
      const response = await send({
        body: { ...valid, notifications },
        dependencies,
        environment: mailEnvironment,
        method: "PUT",
        path,
      });
      expect([response.status, JSON.parse(response.text).notifications]).toEqual([
        200,
        notifications,
      ]);
    });

    it("hands the service the legacy key order with positions normalised to numbers", async () => {
      const replace = recording("replace", () =>
        Effect.succeed({
          replayed: false as const,
          value: {
            email_available: false,
            notifications: quiet,
            signature_templates: [],
            timezone: null,
            updated_at: NOW.toISOString(),
          },
        }),
      );
      await send({
        body: {
          timezone: "UTC",
          signature_templates: [
            { position: "x", name: "n", is_default: true, id: first, body: "b" },
            { id: second, body: "b", name: "n", is_default: false, position: 4 },
          ],
          notifications: {
            channels: { email: { recipients: ["a@example.com"], enabled: true } },
            events: { publication_failed: true, channel_disconnected: false },
          },
        },
        dependencies: { publishingPreferencesService: { get: unexpected, replace } },
        method: "PUT",
        path,
      });
      expect(JSON.stringify(replace.calls[0]?.[2])).toBe(
        JSON.stringify({
          notifications: {
            channels: { email: { enabled: true, recipients: ["a@example.com"] } },
            events: { channel_disconnected: false, publication_failed: true },
          },
          signature_templates: [
            { body: "b", id: first, is_default: true, name: "n", position: 0 },
            { body: "b", id: second, is_default: false, name: "n", position: 4 },
          ],
          timezone: "UTC",
        }),
      );
    });

    describe("boundary validation", () => {
      const events = { channel_disconnected: false, publication_failed: false };
      const email = { enabled: false, recipients: [] as string[] };
      const notifications = { channels: { email }, events };
      const fields = (patch: Record<string, RequestBody>) => ({ ...valid, ...patch });
      const ownKey = (name: string) => Object.fromEntries([[name, 1]]);

      it.each([
        ["an unknown top-level field", fields({ extra: 1 }), unknownField],
        [
          "a missing timezone",
          { notifications, signature_templates: [] },
          "timezone must be a string or null.",
        ],
        ["a numeric timezone", fields({ timezone: 5 }), "timezone must be a string or null."],
        ["an empty timezone", fields({ timezone: "" }), "timezone is invalid."],
        [
          "a timezone of 101 characters",
          fields({ timezone: "x".repeat(101) }),
          "timezone is invalid.",
        ],
        [
          "a missing template list",
          { notifications, timezone: null },
          "signature_templates must be an array of at most 10 templates.",
        ],
        [
          "an object as the template list",
          fields({ signature_templates: {} }),
          "signature_templates must be an array of at most 10 templates.",
        ],
        [
          "eleven templates",
          fields({ signature_templates: Array.from({ length: 11 }, () => template) }),
          "signature_templates must be an array of at most 10 templates.",
        ],
        [
          "a template that is not an object",
          fields({ signature_templates: ["x"] }),
          "Each signature template must be an object.",
        ],
        [
          "a template with an unknown field",
          fields({ signature_templates: [{ ...template, extra: 1 }] }),
          unknownField,
        ],
        [
          "a template without an id",
          fields({ signature_templates: [{ body: "b", is_default: true, name: "n" }] }),
          templateFields,
        ],
        [
          "a template with a numeric name",
          fields({ signature_templates: [{ ...template, name: 5 }] }),
          templateFields,
        ],
        [
          "a template with a null body",
          fields({ signature_templates: [{ ...template, body: null }] }),
          templateFields,
        ],
        [
          "a template whose default flag is a string",
          fields({ signature_templates: [{ ...template, is_default: "true" }] }),
          templateFields,
        ],
        [
          "a missing notifications object",
          { signature_templates: [], timezone: null },
          "notifications must be an object.",
        ],
        [
          "notifications that are not an object",
          fields({ notifications: 5 }),
          "notifications must be an object.",
        ],
        [
          "an unknown notifications field",
          fields({ notifications: { ...notifications, extra: 1 } }),
          unknownField,
        ],
        ["missing events", fields({ notifications: { channels: { email } } }), eventsRequired],
        ["missing channels", fields({ notifications: { events } }), eventsRequired],
        [
          "an unknown events field",
          fields({ notifications: { channels: { email }, events: { ...events, extra: 1 } } }),
          unknownField,
        ],
        [
          "an unknown channels field",
          fields({ notifications: { channels: { email, sms: {} }, events } }),
          unknownField,
        ],
        [
          "a missing email channel",
          fields({ notifications: { channels: {}, events } }),
          "Notification email must be an object.",
        ],
        [
          "an unknown email field",
          fields({ notifications: { channels: { email: { ...email, extra: 1 } }, events } }),
          unknownField,
        ],
        [
          "empty events with an unknown email field",
          fields({ notifications: { channels: { email: { ...email, extra: 1 } }, events: {} } }),
          unknownField,
        ],
        [
          "a non-boolean event with a non-object email",
          fields({
            notifications: {
              channels: { email: 1 },
              events: { ...events, publication_failed: "yes" },
            },
          }),
          "Notification email must be an object.",
        ],
        [
          "an unknown events field with a non-object email",
          fields({
            notifications: { channels: { email: 1 }, events: { ...events, extra: 1 } },
          }),
          unknownField,
        ],
        [
          "a non-boolean event with an unknown email field",
          fields({
            notifications: {
              channels: { email: { ...email, extra: 1 } },
              events: { ...events, publication_failed: "yes" },
            },
          }),
          unknownField,
        ],
        [
          "a __proto__ key in a signature template",
          fields({ signature_templates: [{ ...template, ...ownKey("__proto__") }] }),
          unknownField,
        ],
        [
          "a __proto__ key in notifications",
          fields({ notifications: { ...notifications, ...ownKey("__proto__") } }),
          unknownField,
        ],
        [
          "a __proto__ key in events",
          fields({
            notifications: { channels: { email }, events: { ...events, ...ownKey("__proto__") } },
          }),
          unknownField,
        ],
        [
          "a __proto__ key in channels",
          fields({ notifications: { channels: { email, ...ownKey("__proto__") }, events } }),
          unknownField,
        ],
        [
          "a __proto__ key in the email channel",
          fields({
            notifications: { channels: { email: { ...email, ...ownKey("__proto__") } }, events },
          }),
          unknownField,
        ],
        [
          "a non-boolean event",
          fields({
            notifications: {
              channels: { email },
              events: { ...events, publication_failed: "yes" },
            },
          }),
          choices,
        ],
        [
          "a non-boolean enabled flag",
          fields({ notifications: { channels: { email: { ...email, enabled: 1 } }, events } }),
          choices,
        ],
        [
          "recipients that are not an array",
          fields({
            notifications: {
              channels: { email: { ...email, recipients: "a@example.com" } },
              events,
            },
          }),
          choices,
        ],
        [
          "a non-string recipient",
          fields({ notifications: { channels: { email: { ...email, recipients: [5] } }, events } }),
          choices,
        ],
        [
          "twenty-one recipients",
          fields({
            notifications: {
              channels: {
                email: {
                  ...email,
                  recipients: Array.from({ length: 21 }, (_, index) => `u${index}@example.com`),
                },
              },
              events,
            },
          }),
          choices,
        ],
      ])("answers %s with a 400", async (_example, body, message) => {
        const response = await put(body);
        expect([response.status, response.text]).toEqual([400, invalid(message)]);
      });

      it("lets an unknown top-level field win over every other fault", async () => {
        const response = await put({
          extra: 1,
          notifications: 5,
          signature_templates: 5,
          timezone: 5,
        });
        expect(response.text).toBe(invalid(unknownField));
      });

      it("reports timezone, then templates, then notifications", async () => {
        const all = await put({ notifications: 5, signature_templates: 5, timezone: 5 });
        const later = await put({ notifications: 5, signature_templates: 5, timezone: null });
        expect([all.text, later.text]).toEqual([
          invalid("timezone must be a string or null."),
          invalid("signature_templates must be an array of at most 10 templates."),
        ]);
      });

      it("reports a template's shape before the next template's fields", async () => {
        const response = await put(
          fields({
            signature_templates: [
              { ...template, extra: 1 },
              { ...template, id: 5 },
            ],
          }),
        );
        expect(response.text).toBe(invalid(unknownField));
      });

      it.each([
        ["malformed JSON", "{"],
        ["a JSON string", '"x"'],
        ["a JSON null", "null"],
      ])("answers %s with invalid_request", async (_example, body) => {
        const response = await put(body);
        expect([response.status, response.text]).toEqual([
          400,
          envelope("invalid_request", "The request body must be valid JSON."),
        ]);
      });

      it("checks the body before the Idempotency-Key", async () => {
        const badBody = await put({ ...valid, extra: 1 }, null);
        const noKeyResponse = await put(valid, null);
        expect([badBody.text, noKeyResponse.text]).toEqual([invalid(unknownField), noKey]);
      });
    });

    describe("business validation", () => {
      const replace = (body: RequestBody, environment = mailEnvironment) => {
        const { dependencies } = stored();
        return send({ body, dependencies, environment, method: "PUT", path });
      };
      const withTemplates = (signature_templates: RequestBody[]) => ({
        ...valid,
        signature_templates,
      });
      const email = (enabled: boolean, recipients: string[]) => ({
        ...valid,
        notifications: { ...quiet, channels: { email: { enabled, recipients } } },
      });

      it.each([
        [
          "an unsupported timezone",
          { ...valid, timezone: "Not/AZone" },
          "Use a supported IANA timezone.",
        ],
        [
          "no default template",
          withTemplates([{ ...template, is_default: false }]),
          "Choose exactly one default signature template.",
        ],
        [
          "two default templates",
          withTemplates([template, { ...template, id: second }]),
          "Choose exactly one default signature template.",
        ],
        [
          "a repeated template id",
          withTemplates([template, { ...template, id: first.toUpperCase(), is_default: false }]),
          "Signature template ids must be unique UUIDs.",
        ],
        [
          "an id that is not a UUID",
          withTemplates([{ ...template, id: "nope" }]),
          "Signature template ids must be unique UUIDs.",
        ],
        [
          "a blank template name",
          withTemplates([{ ...template, name: "   " }]),
          "Signature template names must be between 1 and 80 characters.",
        ],
        [
          "a template name of 81 characters",
          withTemplates([{ ...template, name: "n".repeat(81) }]),
          "Signature template names must be between 1 and 80 characters.",
        ],
        [
          "a blank template body",
          withTemplates([{ ...template, body: " " }]),
          "Signature template bodies must be between 1 and 1000 characters.",
        ],
        [
          "an unsupported placeholder",
          withTemplates([{ ...template, body: "Hi {bogus}" }]),
          "Unsupported signature placeholder: {bogus}.",
        ],
        ["an invalid recipient", email(false, ["bad"]), "Use valid email recipients."],
        [
          "email without a recipient",
          email(true, []),
          "Add at least one email recipient before enabling email.",
        ],
      ])("answers %s with a 422", async (_example, body, message) => {
        const response = await replace(body);
        expect([response.status, response.text]).toEqual([422, unprocessable(message)]);
      });

      it("answers enabled email without a mail sender with notification_channel_unavailable", async () => {
        const response = await replace(email(true, ["a@example.com"]), fakeEnv());
        expect([response.status, response.text]).toEqual([
          422,
          envelope(
            "notification_channel_unavailable",
            "Email delivery is not configured for this installation.",
          ),
        ]);
      });

      it("accepts twenty recipients that normalise to fewer", async () => {
        const recipients = Array.from({ length: 20 }, (_, index) => `User${index % 2}@Example.com`);
        const response = await replace(email(false, recipients));
        expect([
          response.status,
          JSON.parse(response.text).notifications.channels.email.recipients,
        ]).toEqual([200, ["user0@example.com", "user1@example.com"]]);
      });
    });

    describe("authorization and idempotency", () => {
      it.each(["editor", "viewer"] satisfies Role[])("refuses a %s", async (role) => {
        const { dependencies } = stored();
        const response = await send({ body: valid, dependencies, method: "PUT", path, role });
        expect([response.status, response.text]).toEqual([
          403,
          envelope("workspace_admin_required", "The workspace admin role is required."),
        ]);
      });

      it("replays a repeated key, and treats a missing position as zero", async () => {
        const { dependencies } = stored();
        const without = { ...template, position: undefined };
        const firstSave = await send({ body: valid, dependencies, method: "PUT", path });
        const replay = await send({
          body: { ...valid, signature_templates: [without] },
          dependencies,
          method: "PUT",
          path,
        });
        expect(firstSave.headers.get("Idempotency-Replayed")).toBeNull();
        expect([replay.status, replay.headers.get("Idempotency-Replayed")]).toEqual([200, "true"]);
        expect(replay.text).toBe(firstSave.text);
      });

      it("rejects a repeated key with a different payload, position included", async () => {
        const { dependencies } = stored();
        await send({ body: valid, dependencies, method: "PUT", path });
        const changed = await send({
          body: { ...valid, signature_templates: [{ ...template, position: 5 }] },
          dependencies,
          method: "PUT",
          path,
        });
        expect([changed.status, changed.text]).toEqual([
          409,
          envelope(
            "idempotency_conflict",
            "The Idempotency-Key was already used with a different request.",
          ),
        ]);
      });

      it("reads back what was saved", async () => {
        const { dependencies } = stored();
        await send({ body: valid, dependencies, method: "PUT", path });
        const read = await send({ dependencies, path, role: "viewer" });
        expect(JSON.parse(read.text).signature_templates).toEqual([template]);
      });
    });
  });
});
