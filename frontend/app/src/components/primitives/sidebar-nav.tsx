import { forwardRef, useRef, useState } from "react";
import { useRouter } from "@tanstack/react-router";
import {
  CircleHelp,
  ChevronsUpDown,
  LogOut,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  Sun,
  UserRound,
} from "lucide-react";
import { BrandMark } from "@meltiply/ui/brand-mark";
import { SidebarGlideHighlight } from "@meltiply/ui/sidebar-glide-highlight";
import { Avatar, AvatarFallback, AvatarImage } from "@meltiply/ui/avatar";
import { Button, type ButtonProps } from "@meltiply/ui/button";
import { useWorkspaceSignOut } from "@/hooks/use-workspace-sign-out";
import { cn } from "@meltiply/ui/utils";
import { useWorkspace } from "@/context/workspace.context";
import { useI18n } from "@/lib/i18n";
import { useTheme } from "@/lib/theme";
import { reportFrontendError } from "@/lib/frontend-telemetry";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@meltiply/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@meltiply/ui/dropdown-menu";
import { workspaceNavItems, type WorkspaceView } from "@/lib/navigation";
import { WorkspaceSwitcher } from "@/components/layout/workspace-switcher";

const PRIMARY_NAV_ITEMS = workspaceNavItems("primary");
const UTILITY_NAV_ITEMS = workspaceNavItems("utility");

const SidebarNavRow = forwardRef<
  HTMLButtonElement,
  ButtonProps & { collapsed?: boolean; active?: boolean; glideTarget?: boolean }
>(({ collapsed = false, active = false, glideTarget = true, title, className, ...props }, ref) => {
  const row = (
    <Button
      ref={ref}
      variant="ghost"
      data-sidebar-item={glideTarget ? "" : undefined}
      data-glide-ignore={glideTarget ? undefined : ""}
      className={cn(
        "relative z-10 h-control w-full justify-start gap-2.25 px-2 text-left text-(length:--font-size-ui) font-normal hover:bg-transparent",
        collapsed && "justify-center px-0",
        active &&
          "bg-surface font-medium text-ink shadow-btn hover:bg-surface dark:bg-hover-2 dark:shadow-none dark:hover:bg-hover-2",
        className,
      )}
      {...props}
    />
  );
  return title ? (
    <Tooltip>
      <TooltipTrigger asChild>{row}</TooltipTrigger>
      <TooltipContent side={collapsed ? "right" : "bottom"}>{title}</TooltipContent>
    </Tooltip>
  ) : (
    row
  );
});
SidebarNavRow.displayName = "SidebarNavRow";

export interface SidebarNavProps {
  currentView: WorkspaceView;
  onNavigate: (view: WorkspaceView, options?: { search?: string }) => void;
  className?: string;
  collapsible?: boolean;
}

const HEADING_CLASS =
  "mt-3.5 px-2 py-1.25 text-(length:--font-size-micro) font-semibold uppercase tracking-wide text-ink-3";

const ACCOUNT_THEMES = [
  { value: "light", icon: Sun },
  { value: "dark", icon: Moon },
  { value: "system", icon: Monitor },
] as const;

function AccountAvatar({ src, className }: { src?: string | null; className?: string }) {
  return (
    <Avatar className={cn("size-6 shrink-0", className)} aria-hidden="true">
      <AvatarImage src={src ?? undefined} alt="" />
      <AvatarFallback className="bg-accent-tint text-accent-ink">
        <UserRound className="size-3.5" />
      </AvatarFallback>
    </Avatar>
  );
}

export function SidebarNav({
  currentView,
  onNavigate,
  className,
  collapsible = true,
}: SidebarNavProps) {
  const { user, workspaceName, workspaces, selectedWorkspaceId, selectWorkspace } = useWorkspace();
  const { t } = useI18n();
  const { requestedTheme, setTheme } = useTheme();
  const [collapsed, setCollapsed] = useState(false);
  const asideRef = useRef<HTMLElement | null>(null);
  const name = workspaceName ?? t("Meltiply Workspace");
  const handleSignOut = useWorkspaceSignOut();
  const router = useRouter();
  const preloadRoute = (path: `/${WorkspaceView}`) => {
    void router
      .preloadRoute({ to: path })
      .catch((cause: unknown) => reportFrontendError(cause, "route-preload"));
  };
  return (
    <TooltipProvider>
      <aside
        ref={asideRef}
        className={cn(
          "relative flex h-full flex-col border-r border-line bg-canvas",
          !collapsible ? "w-full" : collapsed ? "w-sidebar-collapsed" : "w-sidebar",
          className,
        )}
        aria-label={t("Workspace navigation")}
      >
        <SidebarGlideHighlight containerRef={asideRef} snapThreshold={26} />
        <div
          className={cn("flex h-topbar shrink-0 items-center gap-2 px-3", !collapsible && "pr-12")}
        >
          <BrandMark className="size-5.5 shrink-0 text-ink" />
          {!collapsed && (
            <>
              <span
                className="min-w-0 flex-1 truncate text-(length:--font-size-ui) font-semibold"
                title={name}
              >
                {name}
              </span>
              {collapsible && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-6 shrink-0"
                  onClick={() => setCollapsed(true)}
                  aria-label={t("Collapse sidebar")}
                  title={t("Collapse sidebar")}
                >
                  <PanelLeftClose className="size-3.5" />
                </Button>
              )}
            </>
          )}
        </div>
        {workspaces.length > 1 && (
          <div className="shrink-0 px-2 pb-1">
            <WorkspaceSwitcher
              workspaces={workspaces}
              selectedWorkspaceId={selectedWorkspaceId}
              onSelect={selectWorkspace}
              collapsed={collapsed}
            />
          </div>
        )}
        <nav className="hide-scrollbar min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          {collapsed && (
            <SidebarNavRow
              collapsed
              className="mb-1"
              onClick={() => setCollapsed(false)}
              aria-label={t("Expand sidebar")}
              title={t("Expand sidebar")}
            >
              <PanelLeftOpen className="size-4" />
            </SidebarNavRow>
          )}
          {!collapsed && <div className={HEADING_CLASS}>{t("Workspace")}</div>}
          {PRIMARY_NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <div key={item.id} className="relative">
                <SidebarNavRow
                  collapsed={collapsed}
                  active={currentView === item.id}
                  onClick={() => onNavigate(item.id)}
                  onMouseEnter={() => preloadRoute(item.path)}
                  onFocus={() => preloadRoute(item.path)}
                  onPointerDown={() => preloadRoute(item.path)}
                  aria-current={currentView === item.id ? "page" : undefined}
                  aria-label={t(item.label)}
                  title={collapsed ? t(item.label) : undefined}
                >
                  <Icon className="size-4" />
                  {!collapsed && <span>{t(item.label)}</span>}
                </SidebarNavRow>
              </div>
            );
          })}
        </nav>
        <div className="shrink-0 border-t border-line px-2 py-2">
          <SidebarNavRow asChild collapsed={collapsed}>
            <a
              href="https://meltiply.com/docs"
              target="_blank"
              rel="noreferrer"
              data-theme-link
              aria-label={t("Help and resources")}
              title={collapsed ? t("Help and resources") : undefined}
            >
              <CircleHelp className="size-4" />
              {!collapsed && t("Help and resources")}
            </a>
          </SidebarNavRow>
          {UTILITY_NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <SidebarNavRow
                key={item.id}
                collapsed={collapsed}
                active={currentView === item.id}
                onClick={() => onNavigate(item.id)}
                onMouseEnter={() => preloadRoute(item.path)}
                onFocus={() => preloadRoute(item.path)}
                aria-label={t(item.label)}
                aria-current={currentView === item.id ? "page" : undefined}
                title={collapsed ? t(item.label) : undefined}
              >
                <Icon className="size-4" />
                {!collapsed && t(item.label)}
              </SidebarNavRow>
            );
          })}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <SidebarNavRow
                collapsed={collapsed}
                glideTarget={false}
                className="h-9"
                aria-label={t("Account menu")}
                title={collapsed ? t("Account menu") : undefined}
              >
                <span className="flex size-4 shrink-0 items-center justify-center">
                  <AccountAvatar src={user?.avatarUrl} />
                </span>
                {!collapsed && (
                  <>
                    <span className="min-w-0 flex-1 truncate font-medium text-ink">
                      {user?.name || t("Creator")}
                    </span>
                    <ChevronsUpDown className="size-3.25 shrink-0 text-ink-3" />
                  </>
                )}
              </SidebarNavRow>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              side="top"
              align="start"
              sideOffset={8}
              highlight={false}
              className="w-65"
              aria-label={t("Account menu")}
            >
              <div className="flex min-w-0 items-center gap-2.5 px-2 pb-2.5 pt-2">
                <AccountAvatar src={user?.avatarUrl} className="size-8" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-(length:--font-size-ui) font-semibold">
                    {user?.name || t("Creator")}
                  </div>
                  <div className="truncate text-xs text-ink-3">{user?.email}</div>
                </div>
              </div>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => onNavigate("settings", { search: "section=account" })}
              >
                <Settings className="size-3.75" />
                {t("Account settings")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>{t("Theme")}</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                variant="segment"
                value={requestedTheme}
                onValueChange={(value) => {
                  const theme = ACCOUNT_THEMES.find((option) => option.value === value);
                  if (theme) setTheme(theme.value);
                }}
                aria-label={t("Theme")}
                className="mx-1.5 mb-1.5 flex"
              >
                {ACCOUNT_THEMES.map(({ value, icon: Icon }) => (
                  <DropdownMenuRadioItem key={value} value={value} variant="segment">
                    <Icon className="size-3.25" aria-hidden="true" />
                    {value === "light" ? t("Light") : value === "dark" ? t("Dark") : t("System")}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => void handleSignOut()}>
                <LogOut className="size-3.75" />
                {t("Sign out")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </aside>
    </TooltipProvider>
  );
}
