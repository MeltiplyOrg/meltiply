// @vitest-environment jsdom

import * as React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { Button } from "@meltiply/ui/button";
import {
  CenterDialog,
  CenterDialogContent,
  CenterDialogHeader,
  CenterDialogTitle,
} from "@meltiply/ui/center-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  FilterChecklist,
} from "@meltiply/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@meltiply/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@meltiply/ui/select";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@meltiply/ui/tooltip";

afterEach(cleanup);

async function expectAxeClean(container: HTMLElement) {
  const result = await axe.run(container, {
    rules: { "color-contrast": { enabled: false } },
  });
  expect(result.violations).toEqual([]);
}

describe("popup family on UI SDK behaviors", () => {
  it.each([
    { props: {}, name: "Menu trigger" },
    { props: { "aria-label": "Explicit label" }, name: "Explicit label" },
    { props: { "aria-labelledby": "menu-heading" }, name: "Visible heading" },
    {
      props: { "aria-label": "Fallback label", "aria-labelledby": "menu-heading" },
      name: "Visible heading",
    },
  ])("names the dropdown $name using normal ARIA precedence", async ({ props, name }) => {
    render(
      <>
        <h2 id="menu-heading">Visible heading</h2>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button">Menu trigger</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent {...props}>
            <DropdownMenuItem>Archive</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Menu trigger" }));
    expect(await screen.findByRole("menu", { name })).toBeInTheDocument();
  });

  it("supports DropdownMenu keyboard navigation, typeahead, and focus return on Escape", async () => {
    const onRename = vi.fn();
    const { container } = render(
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button">Row actions</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent aria-label="Row actions">
          <DropdownMenuItem>Archive</DropdownMenuItem>
          <DropdownMenuItem onSelect={onRename}>Rename</DropdownMenuItem>
          <DropdownMenuItem>Delete</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    const trigger = screen.getByRole("button", { name: "Row actions" });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });

    const menu = await screen.findByRole("menu", { name: "Row actions" });
    expect(menu).toHaveAttribute("data-menu-surface");
    expect(menu).toHaveAttribute("data-menu-fit-trigger", "dropdown");
    expect(screen.getByRole("menuitem", { name: "Archive" })).toHaveFocus();

    fireEvent.keyDown(menu, { key: "End" });
    expect(screen.getByRole("menuitem", { name: "Delete" })).toHaveFocus();

    fireEvent.keyDown(menu, { key: "Home" });
    expect(screen.getByRole("menuitem", { name: "Archive" })).toHaveFocus();

    fireEvent.keyDown(menu, { key: "r" });
    expect(screen.getByRole("menuitem", { name: "Rename" })).toHaveFocus();

    await expectAxeClean(container);

    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Rename" }), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    await screen.findByRole("menu");
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Rename" }), { key: "r" });
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Rename" }), { key: "Enter" });
    expect(onRename).toHaveBeenCalledOnce();
  });

  it("keeps FilterChecklist open across multi-select toggles and clears via aggregate row", async () => {
    function ChecklistHarness() {
      const [selected, setSelected] = React.useState<string[]>([]);
      return (
        <FilterChecklist
          value={selected}
          onValueChange={setSelected}
          aggregateLabel="All platforms"
          label="Platforms"
          trigger={<Button type="button">Platforms ({selected.length})</Button>}
          options={[
            { value: "instagram", label: "Instagram" },
            { value: "youtube", label: "YouTube" },
          ]}
        />
      );
    }

    const { container } = render(<ChecklistHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Platforms (0)" }));

    expect(await screen.findByRole("menu", { name: "Platforms" })).toBeInTheDocument();
    const instagram = await screen.findByRole("menuitemcheckbox", { name: "Instagram" });
    const youtube = screen.getByRole("menuitemcheckbox", { name: "YouTube" });
    const all = screen.getByRole("menuitemcheckbox", { name: "All platforms" });
    expect(all).toHaveAttribute("aria-checked", "true");

    fireEvent.click(instagram);
    expect(screen.getByRole("button", { name: "Platforms (1)", hidden: true })).toBeInTheDocument();
    expect(screen.getByRole("menu", { name: "Platforms" })).toBeInTheDocument();
    expect(instagram).toHaveAttribute("aria-checked", "true");
    expect(all).toHaveAttribute("aria-checked", "false");

    fireEvent.click(youtube);
    expect(screen.getByRole("menu")).toBeInTheDocument();
    expect(youtube).toHaveAttribute("aria-checked", "true");

    await expectAxeClean(container);

    fireEvent.click(all);
    expect(all).toHaveAttribute("aria-checked", "true");
    expect(instagram).toHaveAttribute("aria-checked", "false");
  });

  it("arbitrates Escape for a DropdownMenu nested inside a dialog without closing the dialog", async () => {
    const onDialogOpenChange = vi.fn();
    render(
      <CenterDialog open onOpenChange={onDialogOpenChange}>
        <CenterDialogContent aria-describedby={undefined}>
          <CenterDialogHeader>
            <CenterDialogTitle>Nested menu dialog</CenterDialogTitle>
          </CenterDialogHeader>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button">More</Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent aria-label="More actions">
              <DropdownMenuItem>Duplicate</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </CenterDialogContent>
      </CenterDialog>,
    );

    const trigger = screen.getByRole("button", { name: "More" });
    fireEvent.click(trigger);
    const item = await screen.findByRole("menuitem", { name: "Duplicate" });

    fireEvent.keyDown(item, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
    expect(onDialogOpenChange).not.toHaveBeenCalled();
  });

  it("supports Select keyboard navigation, typeahead, selection, and ARIA semantics", async () => {
    const onValueChange = vi.fn();
    const { container } = render(
      <Select defaultValue="alpha" onValueChange={onValueChange}>
        <SelectTrigger aria-label="Channel">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="alpha">Alpha</SelectItem>
          <SelectItem value="beta">Beta</SelectItem>
          <SelectItem value="gamma">Gamma</SelectItem>
        </SelectContent>
      </Select>,
    );

    const trigger = screen.getByRole("combobox", { name: "Channel" });
    expect(trigger).toHaveTextContent("Alpha");

    fireEvent.click(trigger);
    const listbox = await screen.findByRole("listbox");
    expect(listbox).toHaveAttribute("data-menu-fit-trigger", "select");

    fireEvent.keyDown(listbox, { key: "End" });
    expect(screen.getByRole("option", { name: "Gamma" })).toHaveFocus();

    fireEvent.keyDown(listbox, { key: "b" });
    expect(screen.getByRole("option", { name: "Beta" })).toHaveFocus();

    await expectAxeClean(container);

    fireEvent.keyDown(screen.getByRole("option", { name: "Beta" }), { key: "Enter" });
    await waitFor(() => expect(screen.queryByRole("listbox")).not.toBeInTheDocument());
    expect(onValueChange).toHaveBeenCalledWith("beta");
    expect(trigger).toHaveTextContent("Beta");
    expect(trigger).toHaveFocus();
  });

  it("supports Popover focus return, Escape dismissal, and inline panel rendering", async () => {
    const { container } = render(
      <Popover>
        <PopoverTrigger asChild>
          <Button type="button">Open details</Button>
        </PopoverTrigger>
        <PopoverContent inline aria-label="Details panel">
          <button type="button">Inside action</button>
        </PopoverContent>
      </Popover>,
    );

    const trigger = screen.getByRole("button", { name: "Open details" });
    fireEvent.click(trigger);

    const dialog = await screen.findByRole("dialog", { name: "Details panel" });
    expect(dialog).not.toHaveAttribute("popover");
    expect(screen.getByRole("button", { name: "Inside action" })).toHaveFocus();

    await expectAxeClean(container);

    fireEvent.keyDown(screen.getByRole("button", { name: "Inside action" }), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });

  it("composes TooltipTrigger with DropdownMenuTrigger and exposes tooltip semantics cleanly", async () => {
    const { container } = render(
      <TooltipProvider delayDuration={0}>
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button type="button" aria-label="Account health">
                  Health
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>Connection needs attention</TooltipContent>
          </Tooltip>
          <DropdownMenuContent aria-label="Account health actions">
            <DropdownMenuItem>Reconnect</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </TooltipProvider>,
    );

    const trigger = screen.getByRole("button", { name: "Account health" });
    expect(trigger).toHaveAccessibleDescription("Connection needs attention");
    await expectAxeClean(container);

    fireEvent.click(trigger);
    expect(await screen.findByRole("menuitem", { name: "Reconnect" })).toBeInTheDocument();
  });

  it("hides closed popup options from accessibility queries while mounted", () => {
    const { container } = render(
      <Select open={false} value="*">
        <SelectTrigger aria-label="Preview operation">
          <SelectValue />
        </SelectTrigger>
        <SelectContent keepMounted aria-label="Preview operation">
          <SelectItem value="*">*</SelectItem>
        </SelectContent>
      </Select>,
    );

    const content = container.ownerDocument.querySelector("[data-slot='select-content']");
    expect(content).toHaveAttribute("data-state", "closed");
    expect(content).toHaveAttribute("aria-hidden", "true");
    expect(content).toHaveAttribute("inert");
    expect(screen.queryByRole("option", { name: "*" })).not.toBeInTheDocument();
  });
});
