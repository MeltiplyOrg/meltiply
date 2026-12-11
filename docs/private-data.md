# Workspace export and account/workspace deletion (#313)

Self-service data export and permanent deletion for Managed Cloud users.
No new environment variables: deletion reuses the Polar settings from
`docs/polar-billing.md` (`POLAR_ACCESS_TOKEN`, optional in selfhost mode
where the Polar step is skipped).

## Export

`GET /workspaces/{workspaceId}/export` (Workspace admin role) returns one
JSON document: workspace configuration, entitlements and limits, members,
Brand Profiles, connected Platform accounts (metadata only), Posts,
Distributions, Assets, publishing queues, and audit history (action,
target, actor id, timestamp only).

Excluded by design:

- Raw OAuth access/refresh tokens and all other credential material.
- Platform account provider metadata and provider options.
- Audit before/after payloads and actor email snapshots.
- Media binary files (Asset rows carry metadata only).

Each collection is capped at 5000 rows; `truncated` is true when a cap was
hit. The response is `Cache-Control: no-store`.

## Deletion

- `POST /workspaces/{workspaceId}/deletion` with
  `{ "confirmation": "<workspace slug>" }` deletes one workspace.
  Workspace admin role required.
- `POST /users/me/deletion` with `{ "confirmation": "DELETE" }` deletes
  the caller's account: the personal workspace (slug
  `workspace-<user id without dashes>`) and any workspace left empty are
  fully torn down, memberships in shared workspaces with other members
  are removed, then sessions and the user record are deleted, so signing
  in again with the old credentials fails.
- `GET /workspaces/{workspaceId}/deletion` and
  `GET /users/me/deletion` report job status, per-step progress, and
  counters. Deletion jobs are keyless mutations with natural idempotency:
  one active job per workspace/account, and retrying a failed job resumes
  it.

Teardown order per workspace, each step safe to re-run:

1. **Polar** (cloud mode only): the subscription is revoked immediately
   (`DELETE /v1/subscriptions/{id}`), so no active subscription is left
   behind. A 404 (already ended) counts as done.
2. **OAuth**: every connected Platform token is decrypted and revoked
   upstream. Failures abort the run and are retried; after three attempts
   the run proceeds best-effort and the failure count lands on the
   receipt.
3. **Media**: every R2 object key for the workspace (asset objects and
   in-flight upload sessions) is deleted. Failures abort before any row
   is deleted.
4. **Database**: the organization row is deleted, cascading to all tenant
   rows (posts, distributions, queues, outbox events, media rows). A
   minimal receipt (scope, workspace id, completed-at, counts only - no
   email, name, or user id) is stored in `deletion_receipts`.

Deleting a personal workspace also deletes the caller's user record when
no memberships remain. The installation owner cannot delete the account
before transferring ownership (409 `installation_owner_account`).

Known follow-up: impersonation (#312) must block these operations while
an operator is impersonating a user; the session claims do not carry the
impersonation marker yet.
