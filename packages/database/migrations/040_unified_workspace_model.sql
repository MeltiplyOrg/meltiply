-- meltiply-release-phase: expand
-- Unified workspace model: every user has a personal workspace in both
-- selfhost and cloud mode, and invited users join the inviter's workspace as
-- ordinary memberships. The is_shared marker and its one-row unique index
-- from migration 012 no longer have a reader: application code resolves
-- workspaces purely from memberships. Existing rows are untouched — the
-- former shared workspace keeps its id, members, and content, and stays the
-- default for its members because their memberships predate any personal
-- workspace created after this migration.

DROP INDEX IF EXISTS one_shared_workspace;

ALTER TABLE organizations DROP COLUMN IF EXISTS is_shared;
