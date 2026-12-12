import type { components } from "./generated/schema";

export { createMeltiplyClient, type MeltiplyClient } from "./client";
export type { components } from "./generated/schema";
export { CONTRACT_VERSION } from "./generated/version";

/** A stable, typed explanation of one rejected publish constraint, derived from OpenAPI. */
export type ValidationIssue = components["schemas"]["ValidationIssue"];

export type {
  CancelSelectionResult,
  ClaimSelectionResult,
  OAuthSelectionAccount,
  OAuthSelectionCandidate,
  OAuthSelectionInit,
  OAuthSelectionPublic,
  OAuthStateCoordinatorStub,
  OAuthStateRecord,
} from "./oauth-state";
