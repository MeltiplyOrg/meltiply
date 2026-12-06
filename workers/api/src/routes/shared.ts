import type { SessionClaims } from "@meltiply/auth";
import type { DatabaseError, Platform } from "@meltiply/domain";
import type {
  OAuthConnection,
  ProviderAdapterError,
  ProviderPublicationRequirements,
  ProviderRegistry,
  ProviderService,
} from "@meltiply/providers";
import type { StorageService } from "@meltiply/storage";
import type { Effect, Layer } from "effect";

import type { CoreApiError } from "../api-errors";
import type { AssetApiService } from "../asset-types";
import type { BrandProfileApiService } from "../brand-profile-service";
import type { CoreApiService } from "../core-types";
import type { ApiWorkerEnv } from "../env";
import type { OAuthConnectionOwner } from "../oauth-connection";
import type { PostApiService } from "../post-types";
import type { PublishingPreferencesApiService } from "../publishing-preferences-service";

export type OAuthConnectionRevoker = (
  env: ApiWorkerEnv,
  session: SessionClaims,
  accountId: string,
  registry: ProviderRegistry,
) => Effect.Effect<void, DatabaseError | ProviderAdapterError, ProviderService>;

export type OAuthConnectionSaver = (
  env: ApiWorkerEnv,
  platform: Platform,
  owner: OAuthConnectionOwner,
  connection: OAuthConnection,
) => Effect.Effect<void, CoreApiError | DatabaseError>;

export type PublicationRequirementsReader = (
  env: ApiWorkerEnv,
  session: SessionClaims,
  accountId: string,
  requestId: string,
  registry: ProviderRegistry,
) => Effect.Effect<ProviderPublicationRequirements, CoreApiError | DatabaseError, ProviderService>;

export interface CoreRouteServices {
  assets: () => Promise<AssetApiService>;
  brandProfiles: () => Promise<BrandProfileApiService>;
  posts: () => Promise<PostApiService>;
  preferences: () => Promise<PublishingPreferencesApiService>;
  readPublicationRequirements: PublicationRequirementsReader;
  registry: () => ProviderRegistry;
  resolveStorageLayer: (env: ApiWorkerEnv) => Layer.Layer<StorageService, never, never>;
  revokeConnection: OAuthConnectionRevoker;
  saveConnection: OAuthConnectionSaver;
  service: () => Promise<CoreApiService>;
}
