import type { AccessClaims, JwtIdentity } from "@meltiply/auth";
import type { OAuthStateCoordinatorStub } from "@meltiply/contracts";
import { mailSenderConfiguration } from "@meltiply/domain/mail-content";
import type { ObjectStorageEnv } from "@meltiply/storage";
import { Context } from "effect";

import type { ResolvedActor } from "./actor-types";
import type { ApiWorkerEnv } from "./env";
import { createCloudflareMailSender, type MailSender } from "./mail";
import { oauthStateStub, type OAuthStateNamespace } from "./oauth-state-client";

export interface AutomationRelayStub {
  relayOutbox(): Promise<{
    claimed: number;
    dead: number;
    failed: number;
    published: number;
  }>;
  requestCommentsSync(organizationId: string, distributionId: string | null): Promise<number>;
}

export interface ApiPlatformBindings {
  ASSETS: R2Bucket;
  AUTOMATION: AutomationRelayStub;
  DB_AUTHENTICATED: Hyperdrive;
  DB_SYSTEM: Hyperdrive;
  MAIL: SendEmail;
  OAUTH_STATE: OAuthStateNamespace;
}

export type ApiRuntimeEnv = ApiWorkerEnv & Partial<ApiPlatformBindings>;

export interface DatabaseBinding {
  readonly authenticated: Hyperdrive | undefined;
  readonly pooling: Pick<ApiWorkerEnv, "DATABASE_POOL_MODE" | "ENVIRONMENT">;
  readonly system: Hyperdrive | undefined;
}

export class Database extends Context.Service<Database, DatabaseBinding>()(
  "meltiply/api/Database",
) {}

export interface OAuthStateBinding {
  readonly bound: boolean;
  readonly stub: (routingKey: string) => OAuthStateCoordinatorStub;
}

export class OAuthState extends Context.Service<OAuthState, OAuthStateBinding>()(
  "meltiply/api/OAuthState",
) {}

export interface AutomationBinding {
  readonly relay: AutomationRelayStub | undefined;
}

export class Automation extends Context.Service<Automation, AutomationBinding>()(
  "meltiply/api/Automation",
) {}

export interface OutboundMailBinding {
  readonly bound: boolean;
  readonly identity: unknown;
  readonly sender: MailSender;
}

export class OutboundMail extends Context.Service<OutboundMail, OutboundMailBinding>()(
  "meltiply/api/OutboundMail",
) {}

export interface AssetBucketBinding {
  readonly bucket: R2Bucket | undefined;
}

export class AssetBucket extends Context.Service<AssetBucket, AssetBucketBinding>()(
  "meltiply/api/AssetBucket",
) {}

export type ApiBindingServices = AssetBucket | Automation | Database | OAuthState | OutboundMail;

export type ApiBindings = Context.Context<ApiBindingServices>;

export type ApiWorkerEnvironment = {
  Bindings: ApiWorkerEnv;
  Variables: {
    actor: ResolvedActor | undefined;
    bindings: ApiBindings;
    identity: JwtIdentity;
    operator: AccessClaims;
    requestId: string;
    traceId: string;
    traceparent: string | undefined;
  };
};

export function apiBindings(env: ApiRuntimeEnv): ApiBindings {
  return Context.make(Database, {
    authenticated: env.DB_AUTHENTICATED,
    pooling: env,
    system: env.DB_SYSTEM,
  }).pipe(
    Context.add(OAuthState, {
      bound: Boolean(env.OAUTH_STATE),
      stub: (routingKey) => oauthStateStub(env.OAUTH_STATE, routingKey),
    }),
    Context.add(Automation, { relay: env.AUTOMATION }),
    Context.add(OutboundMail, {
      bound: Boolean(env.MAIL?.send),
      identity: env.MAIL,
      sender: createCloudflareMailSender(env.MAIL, mailSenderConfiguration(env)),
    }),
    Context.add(AssetBucket, { bucket: env.ASSETS }),
  );
}

export function objectStorageEnv(
  env: ObjectStorageEnv,
  { bucket }: AssetBucketBinding,
): ObjectStorageEnv {
  return bucket ? { ...env, ASSETS: bucket } : env;
}

export function hasConnectionString(binding: Hyperdrive | undefined): boolean {
  return Boolean(binding?.connectionString?.trim());
}
