import { Effect } from "effect";
import type { Hono } from "hono";
import { z } from "zod";

import { requireActor } from "../authorization";
import * as inbox from "../contract/inbox";
import * as preferences from "../contract/preferences";
import { registerMutation, registerQuery } from "../contract/register";
import { fromPromise } from "../effect/route";
import type { ApiWorkerEnvironment } from "../bindings";
import { scheduleInboxCommentSync } from "../inbox-service";
import type { CoreRouteServices } from "./shared";

const positionOf = z.number().catch(0);

function replacement(body: preferences.PublishingPreferencesBody) {
  const { channels, events } = body.notifications;
  return {
    notifications: {
      channels: {
        email: { enabled: channels.email.enabled, recipients: channels.email.recipients },
      },
      events: {
        channel_disconnected: events.channel_disconnected,
        publication_failed: events.publication_failed,
      },
    },
    signature_templates: body.signature_templates.map((template) => ({
      body: template.body,
      id: template.id,
      is_default: template.is_default,
      name: template.name,
      position: positionOf.parse(template.position),
    })),
    timezone: body.timezone,
  };
}

export function registerInboxAndPreferencesRoutes(
  app: Hono<ApiWorkerEnvironment>,
  services: CoreRouteServices,
): void {
  registerQuery(app, inbox.listInboxComments, (c, _params, query) =>
    Effect.gen(function* () {
      const core = yield* fromPromise(services.service);
      const comments = yield* core.inbox(c.env, requireActor(c).claims, {
        ...(query.distribution_id ? { distributionId: query.distribution_id } : {}),
        ...(query.brand_profile_id ? { brandProfileId: query.brand_profile_id } : {}),
        limit: query.limit,
        offset: query.offset,
        ...(query.platform ? { platform: query.platform } : {}),
        ...(query.reply_status ? { replyStatus: query.reply_status } : {}),
        unreplied: query.unreplied,
      });
      scheduleInboxCommentSync(c, requireActor(c).workspace.id, query.distribution_id);
      return comments;
    }),
  );

  registerMutation(app, inbox.replyToComment, (c, { body, idempotencyKey, params }) =>
    Effect.gen(function* () {
      const core = yield* fromPromise(services.service);
      return yield* core.replyToComment(
        c.env,
        requireActor(c).claims,
        params.comment_id,
        body.brand_profile_id,
        body.text,
        idempotencyKey,
        c.get("requestId"),
        c.get("traceparent"),
      );
    }),
  );

  registerQuery(app, preferences.getPublishingPreferences, (c) =>
    Effect.gen(function* () {
      const service = yield* fromPromise(services.preferences);
      return yield* service.get(c.env, requireActor(c).claims);
    }),
  );

  registerMutation(app, preferences.updatePublishingPreferences, (c, { body, idempotencyKey }) =>
    Effect.gen(function* () {
      const service = yield* fromPromise(services.preferences);
      return yield* service.replace(
        c.env,
        requireActor(c).claims,
        replacement(body),
        idempotencyKey,
      );
    }),
  );
}
