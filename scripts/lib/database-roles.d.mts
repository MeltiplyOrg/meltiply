export interface DatabaseRoleRow {
  readonly current_user?: string;
  readonly session_user?: string;
  readonly rolname?: string;
  readonly rolbypassrls?: boolean;
  readonly rolsuper?: boolean;
}

export interface DatabaseRoleClient {
  connect(): Promise<void>;
  query(text: string, values: string[][]): Promise<{ rows?: DatabaseRoleRow[] }>;
  end(): Promise<void>;
}

export function assertDatabaseRoles(input: {
  environment: Record<string, string | undefined>;
  clientFactory?: (connectionString: string) => Promise<DatabaseRoleClient>;
  systemClient?: Pick<DatabaseRoleClient, "query">;
}): Promise<{ status: "verified" }>;
