// @vitest-environment jsdom

import * as React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@meltiply/ui/tabs";

afterEach(cleanup);

function ControlledTabs({ onValueChange }: { onValueChange: (value: string) => void }) {
  const [value, setValue] = React.useState("accounts");
  return (
    <Tabs
      value={value}
      onValueChange={(next) => {
        setValue(next);
        onValueChange(next);
      }}
    >
      <TabsList variant="line" aria-label="Directory sections">
        <TabsTrigger value="accounts">Accounts</TabsTrigger>
        <TabsTrigger value="profiles">Brand Profiles</TabsTrigger>
        <TabsTrigger value="archived" disabled>
          Archived
        </TabsTrigger>
      </TabsList>
      <TabsContent value="accounts">Accounts panel</TabsContent>
      <TabsContent value="profiles">Profiles panel</TabsContent>
      <TabsContent value="archived">Archived panel</TabsContent>
    </Tabs>
  );
}

describe("Tabs", () => {
  it("supports keyboard navigation with Arrow, Home, and End keys and preserves ARIA contracts", async () => {
    const onValueChange = vi.fn();
    const { container } = render(<ControlledTabs onValueChange={onValueChange} />);

    const tablist = screen.getByRole("tablist", { name: "Directory sections" });
    const accountsTab = screen.getByRole("tab", { name: "Accounts" });
    const profilesTab = screen.getByRole("tab", { name: "Brand Profiles" });
    const archivedTab = screen.getByRole("tab", { name: "Archived" });

    expect(tablist).toHaveAttribute("data-variant", "line");
    expect(accountsTab).toHaveAttribute("aria-selected", "true");
    expect(accountsTab).toHaveAttribute("data-state", "active");
    expect(accountsTab).toHaveAttribute("tabindex", "0");
    expect(profilesTab).toHaveAttribute("aria-selected", "false");
    expect(profilesTab).toHaveAttribute("data-state", "inactive");
    expect(profilesTab).toHaveAttribute("tabindex", "-1");
    expect(archivedTab).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Accounts panel");

    accountsTab.focus();
    fireEvent.keyDown(accountsTab, { key: "ArrowRight" });
    expect(profilesTab).toHaveFocus();
    expect(profilesTab).toHaveAttribute("aria-selected", "true");
    expect(profilesTab).toHaveAttribute("data-state", "active");
    expect(onValueChange).toHaveBeenCalledWith("profiles");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Profiles panel");

    fireEvent.keyDown(profilesTab, { key: "Home" });
    expect(accountsTab).toHaveFocus();
    expect(accountsTab).toHaveAttribute("aria-selected", "true");
    expect(onValueChange).toHaveBeenLastCalledWith("accounts");

    fireEvent.keyDown(accountsTab, { key: "End" });
    expect(archivedTab).toHaveFocus();
    expect(accountsTab).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(archivedTab, { key: "ArrowLeft" });
    expect(profilesTab).toHaveFocus();
    expect(profilesTab).toHaveAttribute("aria-selected", "true");

    const results = await axe.run(container, {
      rules: { "color-contrast": { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });

  it("renders SlidingHighlight on segment and line variants and omits it on navigation", () => {
    const { rerender, container } = render(
      <Tabs defaultValue="a">
        <TabsList aria-label="Modes" variant="segment">
          <TabsTrigger value="a">A</TabsTrigger>
          <TabsTrigger value="b">B</TabsTrigger>
        </TabsList>
        <TabsContent value="a">Panel A</TabsContent>
        <TabsContent value="b">Panel B</TabsContent>
      </Tabs>,
    );

    expect(container.querySelector('[role="tablist"] [aria-hidden="true"]')).toBeInTheDocument();

    rerender(
      <Tabs defaultValue="a">
        <TabsList aria-label="Modes" variant="navigation">
          <TabsTrigger value="a">A</TabsTrigger>
          <TabsTrigger value="b">B</TabsTrigger>
        </TabsList>
        <TabsContent value="a">Panel A</TabsContent>
        <TabsContent value="b">Panel B</TabsContent>
      </Tabs>,
    );

    expect(
      container.querySelector('[role="tablist"] [aria-hidden="true"]'),
    ).not.toBeInTheDocument();
  });
});
