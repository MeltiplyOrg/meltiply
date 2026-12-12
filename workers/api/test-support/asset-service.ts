import { StorageService, type StorageServiceShape } from "@meltiply/storage";
import { Effect } from "effect";

import { createAssetApiService } from "../src/asset-service";
import type { AssetApiService } from "../src/asset-types";

type BoundAssetApiService = {
  [K in keyof AssetApiService]: AssetApiService[K] extends (
    ...args: infer Args
  ) => Effect.Effect<infer Value, infer ServiceError, infer Services>
    ? (...args: Args) => Effect.Effect<Value, ServiceError, Exclude<Services, StorageService>>
    : AssetApiService[K];
};

export function createBoundAssetApiService({
  storageService,
  ...options
}: NonNullable<Parameters<typeof createAssetApiService>[0]> & {
  readonly storageService: StorageServiceShape;
}): BoundAssetApiService {
  const service = createAssetApiService(options);
  const bind = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.provideService(StorageService, storageService));
  return {
    abortUploadSession: (...args) => bind(service.abortUploadSession(...args)),
    completeUploadSession: (...args) => bind(service.completeUploadSession(...args)),
    createUploadPartUrls: (...args) => bind(service.createUploadPartUrls(...args)),
    createUploadSession: (...args) => bind(service.createUploadSession(...args)),
    getAsset: (...args) => bind(service.getAsset(...args)),
    getAssetDownloadUrl: (...args) => bind(service.getAssetDownloadUrl(...args)),
    getAssetPreviewUrl: (...args) => bind(service.getAssetPreviewUrl(...args)),
    getUploadSession: (...args) => bind(service.getUploadSession(...args)),
  };
}
