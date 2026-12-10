import { Building2, Check, ChevronsUpDown } from "lucide-react";

import { Button } from "@meltiply/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@meltiply/ui/dropdown-menu";
import { cn } from "@meltiply/ui/utils";

import { useI18n } from "@/lib/i18n";
import { workspaceRoleLabel } from "@/lib/format";
import type { MyWorkspace } from "@/types";

interface WorkspaceSwitcherProps {
  workspaces: readonly MyWorkspace[];
  selectedWorkspaceId: string | null;
  onSelect: (workspaceId: string | null) => void;
  collapsed?: boolean;
}

export function WorkspaceSwitcher({
  workspaces,
  selectedWorkspaceId,
  onSelect,
  collapsed = false,
}: WorkspaceSwitcherProps): React.ReactElement | null {
  const { t } = useI18n();

  if (workspaces.length <= 1) return null;

  const activeWorkspace =
    workspaces.find((workspace) => workspace.id === selectedWorkspaceId) ?? workspaces[0];
  if (!activeWorkspace) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          aria-label={t("Switch workspace")}
          title={collapsed ? activeWorkspace.name : undefined}
          className={cn(
            "h-control w-full justify-start gap-2 px-2 text-left text-(length:--font-size-ui) font-normal hover:bg-transparent",
            collapsed && "justify-center px-0",
          )}
        >
          <Building2 className="size-4 shrink-0" aria-hidden="true" />
          {!collapsed && (
            <>
              <span className="min-w-0 flex-1 truncate font-medium">{activeWorkspace.name}</span>
              <ChevronsUpDown className="size-3.25 shrink-0 text-ink-3" aria-hidden="true" />
            </>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side={collapsed ? "right" : "bottom"}
        align="start"
        sideOffset={8}
        className="w-65"
        aria-label={t("Switch workspace")}
      >
        {workspaces.map((workspace) => {
          const isActive = workspace.id === activeWorkspace.id;
          return (
            <DropdownMenuItem
              key={workspace.id}
              aria-current={isActive ? "true" : undefined}
              onSelect={() => onSelect(workspace.id)}
            >
              <Check
                className={cn("size-3.75 shrink-0", !isActive && "opacity-0")}
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1 truncate">{workspace.name}</span>
              <span className="shrink-0 text-xs text-ink-3">
                {workspaceRoleLabel(t, workspace.role)}
              </span>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
