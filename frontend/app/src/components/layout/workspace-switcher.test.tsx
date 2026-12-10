// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { I18nProvider } from "@/lib/i18n";
import type { MyWorkspace } from "@/types";

import { WorkspaceSwitcher } from "./workspace-switcher";

const personalWorkspace: MyWorkspace = {
  id: "ws-personal",
  name: "Ada's Studio",
  slug: "workspace-ada",
  role: "admin",
  is_personal: true,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
};

const teamWorkspace: MyWorkspace = {
  id: "ws-team",
  name: "Shared Studio",
  slug: "shared-studio",
  role: "editor",
  is_personal: false,
  created_at: "2026-01-02T00:00:00.000Z",
  updated_at: "2026-01-02T00:00:00.000Z",
};

function renderSwitcher(props: {
  workspaces: MyWorkspace[];
  selectedWorkspaceId: string | null;
  onSelect?: (workspaceId: string | null) => void;
  collapsed?: boolean;
}) {
  return render(
    <I18nProvider>
      <WorkspaceSwitcher
        workspaces={props.workspaces}
        selectedWorkspaceId={props.selectedWorkspaceId}
        onSelect={props.onSelect ?? vi.fn()}
        collapsed={props.collapsed}
      />
    </I18nProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("WorkspaceSwitcher", () => {
  it("renders nothing with a single workspace", () => {
    renderSwitcher({ workspaces: [personalWorkspace], selectedWorkspaceId: null });

    expect(screen.queryByRole("button", { name: "Switch workspace" })).toBeNull();
  });

  it("renders nothing with no workspaces", () => {
    renderSwitcher({ workspaces: [], selectedWorkspaceId: null });

    expect(screen.queryByRole("button", { name: "Switch workspace" })).toBeNull();
  });

  it("defaults to the first workspace and selects another on choice", async () => {
    const onSelect = vi.fn();
    renderSwitcher({
      workspaces: [personalWorkspace, teamWorkspace],
      selectedWorkspaceId: null,
      onSelect,
    });

    const trigger = screen.getByRole("button", { name: "Switch workspace" });
    expect(trigger).toHaveTextContent("Ada's Studio");

    fireEvent.pointerDown(trigger, { button: 0 });
    const teamItem = await screen.findByRole("menuitem", { name: /Shared Studio/ });
    expect(teamItem).toHaveTextContent("Editor");
    expect(screen.getByRole("menuitem", { name: /Ada's Studio/ })).toHaveTextContent("Admin");

    fireEvent.click(teamItem);
    expect(onSelect).toHaveBeenCalledWith("ws-team");
  });

  it("shows the selected workspace as active", async () => {
    renderSwitcher({
      workspaces: [personalWorkspace, teamWorkspace],
      selectedWorkspaceId: "ws-team",
    });

    const trigger = screen.getByRole("button", { name: "Switch workspace" });
    expect(trigger).toHaveTextContent("Shared Studio");

    fireEvent.pointerDown(trigger, { button: 0 });
    const teamItem = await screen.findByRole("menuitem", { name: /Shared Studio/ });
    await waitFor(() => expect(teamItem).toHaveAttribute("aria-current", "true"));
    expect(screen.getByRole("menuitem", { name: /Ada's Studio/ })).not.toHaveAttribute(
      "aria-current",
    );
  });
});
