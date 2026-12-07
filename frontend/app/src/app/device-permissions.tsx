import { can, type WorkspaceRole } from "@meltiply/domain";
import { CheckCircle2 } from "lucide-react";
import { useI18n } from "@/lib/i18n";

export function DevicePermissions({
  role,
  installationOwner,
}: {
  role: WorkspaceRole;
  installationOwner: boolean;
}) {
  const { t } = useI18n();
  const permissions = [
    t("Read Posts, Channels, and Analytics."),
    ...(can(role, installationOwner, "content:write") ? [t("Create and edit Posts.")] : []),
    ...(can(role, installationOwner, "content:delete-published")
      ? [t("Delete published Posts.")]
      : []),
    ...(can(role, installationOwner, "brand-profile:manage") ? [t("Manage Brand Profiles.")] : []),
    ...(can(role, installationOwner, "channel:manage") ? [t("Connect and manage Channels.")] : []),
    ...(can(role, installationOwner, "member:manage")
      ? [t("Manage Workspace members and invitations.")]
      : []),
    ...(can(role, installationOwner, "workspace:rename") ? [t("Change Workspace settings.")] : []),
    ...(can(role, installationOwner, "audit:read") ? [t("Read the Workspace audit log.")] : []),
    ...(can(role, installationOwner, "installation:manage") ? [t("Manage the installation.")] : []),
    ...(can(role, installationOwner, "member:assign-admin") ? [t("Assign Workspace Admins.")] : []),
  ];
  return (
    <ul className="grid gap-x-6 gap-y-1.5 text-sm text-ink-2 sm:grid-cols-2">
      {permissions.map((permission) => (
        <li key={permission} className="flex items-start gap-2">
          <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-green" aria-hidden="true" />
          <span>{permission}</span>
        </li>
      ))}
    </ul>
  );
}
