import type { OAuthSelectionAccount, OAuthStateRecord } from "@meltiply/contracts";

export interface OAuthSelectionRecord {
  readonly account_ids: ReadonlyArray<string>;
  claim?: {
    readonly brand_profile_id: string;
    readonly expires_at: number;
    readonly idempotency_key: string;
    readonly token: string;
  };
  completed_account_id?: string;
  completed_brand_profile_id?: string;
  completed_idempotency_key?: string;
  expires_at: number;
  readonly id: string;
  readonly organization_id: string;
  pinned_account_id?: string;
  readonly platform: string;
  ready: boolean;
  status: "pending" | "completed" | "cancelled";
  readonly user_id: string;
}

export type OAuthStateStorageEntry =
  | OAuthSelectionAccount
  | OAuthSelectionRecord
  | OAuthStateRecord
  | { readonly encrypted_connection: string };
