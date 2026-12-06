import { isUuid } from "@meltiply/domain";
import { z } from "zod";

export const timestamp = z.string().meta({ format: "date-time" });
export const nullableTimestamp = z.string().nullable().meta({ format: "date-time" });

export const WorkspaceRole = z
  .enum(["admin", "editor", "viewer"], { error: "role must be admin, editor, or viewer." })
  .meta({ id: "WorkspaceRole" });

export const workspaceId = z.string().refine(isUuid, "workspace_id must be a valid UUID.").meta({
  description:
    "Workspace UUID addressed by this lifecycle operation. The server\nresolves the caller's membership and role for this workspace; the\nX-Workspace-ID header is not used on workspace lifecycle routes.\n",
  format: "uuid",
});
export const workspaceParams = z.object({ workspaceId });
