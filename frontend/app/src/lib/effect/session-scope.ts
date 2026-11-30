export interface SessionScope {
  readonly isSignedIn: boolean;
  readonly workspaceId: string | null;
  readonly brandProfileId: string | null;
}
