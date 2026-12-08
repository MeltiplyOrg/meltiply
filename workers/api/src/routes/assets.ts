import {
  createObjectStoreFromEnv,
  PROVIDER_MEDIA_ROUTE_PREFIX,
  validateProviderMediaKey,
  verifyProviderMediaSignature,
  type ConfiguredObjectStore,
} from "@meltiply/storage";
import { Effect, Context as Services } from "effect";
import type { Hono } from "hono";

import { requireActor } from "../authorization";
import { AssetBucket, objectStorageEnv, type ApiWorkerEnvironment } from "../bindings";
import * as contract from "../contract/assets";
import { registerMutation, registerQuery } from "../contract/register";
import { fromPromise } from "../effect/route";
import { errorResponse } from "../responses";
import type { CoreRouteServices } from "./shared";

const expiryPattern = /^\d{1,15}$/;

function providerMediaKey(pathname: string): string | undefined {
  const suffix = pathname.slice(PROVIDER_MEDIA_ROUTE_PREFIX.length);
  if (!suffix) return undefined;
  const segments: string[] = [];
  for (const encoded of suffix.split("/")) {
    let segment: string;
    try {
      segment = decodeURIComponent(encoded);
    } catch {
      return undefined;
    }
    if (!segment || segment.includes("/")) return undefined;
    segments.push(segment);
  }
  if (segments.length < 3) return undefined;
  try {
    return validateProviderMediaKey(segments.join("/"));
  } catch {
    return undefined;
  }
}

export function registerAssetRoutes(
  app: Hono<ApiWorkerEnvironment>,
  services: CoreRouteServices,
): void {
  app.get(`${PROVIDER_MEDIA_ROUTE_PREFIX}*`, async (c) => {
    const key = providerMediaKey(c.req.path);
    const expires = c.req.query("expires");
    const signature = c.req.query("signature");
    const expiresAt = expires && expiryPattern.test(expires) ? Number(expires) : NaN;
    if (
      !key ||
      !signature ||
      !Number.isSafeInteger(expiresAt) ||
      !(await verifyProviderMediaSignature(
        c.env.TOKEN_ENCRYPTION_KEY,
        expiresAt,
        key,
        signature,
      )) ||
      expiresAt <= Math.floor(Date.now() / 1000)
    ) {
      return errorResponse(
        c.get("requestId"),
        403,
        "media_url_invalid",
        "The media URL is invalid or has expired.",
      );
    }
    let store: ConfiguredObjectStore | undefined;
    try {
      store = createObjectStoreFromEnv(
        objectStorageEnv(c.env, Services.get(c.var.bindings, AssetBucket)),
      );
    } catch {
      return errorResponse(
        c.get("requestId"),
        503,
        "service_unavailable",
        "Asset storage is unavailable.",
      );
    }
    const object = await store.read(key);
    if (!object) {
      return errorResponse(c.get("requestId"), 404, "not_found", "The media object was not found.");
    }
    return new Response(object.body, {
      headers: {
        "Cache-Control": "private, no-store",
        "Content-Length": String(object.size),
        "Content-Type": object.contentType ?? "application/octet-stream",
        "X-Request-ID": c.get("requestId"),
      },
      status: 200,
    });
  });

  registerMutation(
    app,
    contract.createUploadSession,
    (c, { body, idempotencyKey: key }) =>
      Effect.gen(function* () {
        const assetService = yield* fromPromise(services.assets);
        return yield* assetService.createUploadSession(
          c.env,
          requireActor(c).claims,
          body,
          key,
          c.get("requestId"),
        );
      }),
    services.resolveStorageLayer,
  );

  registerQuery(
    app,
    contract.getUploadSession,
    (c, { session_id: sessionId }) =>
      Effect.gen(function* () {
        const assetService = yield* fromPromise(services.assets);
        return yield* assetService.getUploadSession(c.env, requireActor(c).claims, sessionId);
      }),
    services.resolveStorageLayer,
  );

  registerMutation(
    app,
    contract.abortUploadSession,
    (c, { idempotencyKey: key, params: { session_id: sessionId } }) =>
      Effect.gen(function* () {
        const assetService = yield* fromPromise(services.assets);
        return yield* assetService.abortUploadSession(
          c.env,
          requireActor(c).claims,
          sessionId,
          key,
        );
      }),
    services.resolveStorageLayer,
  );

  registerMutation(
    app,
    contract.createUploadPartUrls,
    (c, { body, idempotencyKey: key, params: { session_id: sessionId } }) =>
      Effect.gen(function* () {
        const assetService = yield* fromPromise(services.assets);
        const value = yield* assetService.createUploadPartUrls(
          c.env,
          requireActor(c).claims,
          sessionId,
          body,
          key,
        );
        return { replayed: false as const, value };
      }),
    services.resolveStorageLayer,
  );

  registerMutation(
    app,
    contract.completeUploadSession,
    (c, { body, idempotencyKey: key, params: { session_id: sessionId } }) =>
      Effect.gen(function* () {
        const assetService = yield* fromPromise(services.assets);
        return yield* assetService.completeUploadSession(
          c.env,
          requireActor(c).claims,
          sessionId,
          body,
          key,
          c.get("requestId"),
        );
      }),
    services.resolveStorageLayer,
  );

  registerQuery(
    app,
    contract.getAssetDownloadUrl,
    (c, { asset_id: assetId }) =>
      Effect.gen(function* () {
        const assetService = yield* fromPromise(services.assets);
        return yield* assetService.getAssetDownloadUrl(c.env, requireActor(c).claims, assetId);
      }),
    services.resolveStorageLayer,
  );

  registerQuery(
    app,
    contract.getAssetPreviewUrl,
    (c, { asset_id: assetId }) =>
      Effect.gen(function* () {
        const assetService = yield* fromPromise(services.assets);
        return yield* assetService.getAssetPreviewUrl(c.env, requireActor(c).claims, assetId);
      }),
    services.resolveStorageLayer,
  );

  registerQuery(app, contract.getAsset, (c, { asset_id: assetId }) =>
    Effect.gen(function* () {
      const assetService = yield* fromPromise(services.assets);
      return yield* assetService.getAsset(c.env, requireActor(c).claims, assetId);
    }),
  );
}
