// @vitest-environment jsdom

import * as React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { Button } from "@meltiply/ui/button";
import {
  CenterAlertDialog,
  CenterAlertDialogAction,
  CenterAlertDialogCancel,
  CenterAlertDialogContent,
  CenterAlertDialogDescription,
  CenterAlertDialogFooter,
  CenterAlertDialogHeader,
  CenterAlertDialogTitle,
} from "@meltiply/ui/center-alert-dialog";
import {
  CenterDialog,
  CenterDialogContent,
  CenterDialogDescription,
  CenterDialogFooter,
  CenterDialogHeader,
  CenterDialogTitle,
  CenterDialogTrigger,
  NavigationDialogContent,
} from "@meltiply/ui/center-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@meltiply/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@meltiply/ui/popover";
import { SideDialog } from "@meltiply/ui/side-dialog";

afterEach(async () => {
  await act(async () => cleanup());
  vi.restoreAllMocks();
});

async function expectAxeClean(container: HTMLElement) {
  const result = await axe.run(container, {
    rules: { "color-contrast": { enabled: false } },
  });
  expect(result.violations).toEqual([]);
}

describe("dialog family on UI SDK behaviors", () => {
  it("exposes CenterDialog roles, names, states, focus containment, and axe-core compliance", async () => {
    const { container } = render(
      <>
        <button type="button">Outside control</button>
        <CenterDialog>
          <CenterDialogTrigger asChild>
            <Button type="button">Edit workspace</Button>
          </CenterDialogTrigger>
          <CenterDialogContent closeLabel="Dismiss editor">
            <CenterDialogHeader>
              <CenterDialogTitle>Workspace settings</CenterDialogTitle>
              <CenterDialogDescription>Rename the active workspace.</CenterDialogDescription>
            </CenterDialogHeader>
            <label>
              Workspace name
              <input defaultValue="Studio" />
            </label>
            <CenterDialogFooter>
              <Button type="button">Save changes</Button>
            </CenterDialogFooter>
          </CenterDialogContent>
        </CenterDialog>
      </>,
    );

    const trigger = screen.getByRole("button", { name: "Edit workspace" });
    const outside = screen.getByRole("button", { name: "Outside control" });
    const focusSpy = vi.spyOn(trigger, "focus");

    trigger.focus();
    fireEvent.click(trigger);

    const dialog = await screen.findByRole("dialog", { name: "Workspace settings" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAccessibleDescription("Rename the active workspace.");
    expect(dialog).toHaveAttribute("data-state", "open");
    expect(dialog).toHaveAttribute("data-open");

    const input = screen.getByRole("textbox", { name: "Workspace name" });
    const save = screen.getByRole("button", { name: "Save changes" });
    const close = screen.getByRole("button", { name: "Dismiss editor" });

    await waitFor(() => expect(input).toHaveFocus());

    close.focus();
    fireEvent.keyDown(close, { key: "Tab" });
    expect(input).toHaveFocus();

    fireEvent.keyDown(input, { key: "Tab", shiftKey: true });
    expect(close).toHaveFocus();
    expect(outside).not.toHaveFocus();

    save.focus();
    expect(save).toHaveFocus();

    await expectAxeClean(container);

    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("blocks outside dismissal on CenterAlertDialog, focuses Cancel, and cancels on Escape", async () => {
    function AlertHarness() {
      const [open, setOpen] = React.useState(false);
      return (
        <>
          <Button type="button" onClick={() => setOpen(true)}>
            Delete workspace
          </Button>
          <CenterAlertDialog open={open} onOpenChange={setOpen}>
            <CenterAlertDialogContent>
              <CenterAlertDialogHeader>
                <CenterAlertDialogTitle>Delete workspace?</CenterAlertDialogTitle>
                <CenterAlertDialogDescription>
                  All drafts will be removed permanently.
                </CenterAlertDialogDescription>
              </CenterAlertDialogHeader>
              <CenterAlertDialogFooter>
                <CenterAlertDialogCancel>Cancel</CenterAlertDialogCancel>
                <CenterAlertDialogAction>Delete permanently</CenterAlertDialogAction>
              </CenterAlertDialogFooter>
            </CenterAlertDialogContent>
          </CenterAlertDialog>
        </>
      );
    }

    const { container } = render(<AlertHarness />);
    const opener = screen.getByRole("button", { name: "Delete workspace" });
    const focusSpy = vi.spyOn(opener, "focus");

    opener.focus();
    fireEvent.click(opener);

    const dialog = await screen.findByRole("alertdialog", { name: "Delete workspace?" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAccessibleDescription("All drafts will be removed permanently.");

    const cancel = screen.getByRole("button", { name: "Cancel" });
    const action = screen.getByRole("button", { name: "Delete permanently" });
    await waitFor(() => expect(cancel).toHaveFocus());

    action.focus();
    fireEvent.keyDown(action, { key: "Tab" });
    expect(cancel).toHaveFocus();

    const backdrop = document.querySelector("[data-dialog-backdrop]");
    if (!(backdrop instanceof HTMLElement)) throw new Error("alert backdrop missing");
    fireEvent.pointerDown(backdrop, { button: 0 });
    fireEvent.pointerUp(backdrop, { button: 0 });
    fireEvent.click(backdrop);

    expect(screen.getByRole("alertdialog", { name: "Delete workspace?" })).toBeInTheDocument();
    expect(cancel).toHaveFocus();

    await expectAxeClean(container);

    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(opener).toHaveFocus();
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("respects preventDefault on CenterAlertDialogAction and closes when not prevented", async () => {
    const onConfirm = vi.fn();
    function AsyncConfirmHarness() {
      const [open, setOpen] = React.useState(true);
      const [block, setBlock] = React.useState(true);
      return (
        <CenterAlertDialog open={open} onOpenChange={setOpen}>
          <CenterAlertDialogContent>
            <CenterAlertDialogHeader>
              <CenterAlertDialogTitle>Confirm queue removal</CenterAlertDialogTitle>
              <CenterAlertDialogDescription>
                Queue slots will be freed.
              </CenterAlertDialogDescription>
            </CenterAlertDialogHeader>
            <CenterAlertDialogFooter>
              <CenterAlertDialogCancel>Cancel</CenterAlertDialogCancel>
              <CenterAlertDialogAction
                onClick={(event) => {
                  onConfirm();
                  if (block) {
                    event.preventDefault();
                    setBlock(false);
                  }
                }}
              >
                Remove
              </CenterAlertDialogAction>
            </CenterAlertDialogFooter>
          </CenterAlertDialogContent>
        </CenterAlertDialog>
      );
    }

    render(<AsyncConfirmHarness />);
    const remove = await screen.findByRole("button", { name: "Remove" });

    fireEvent.click(remove);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alertdialog", { name: "Confirm queue removal" })).toBeInTheDocument();

    fireEvent.click(remove);
    expect(onConfirm).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  });

  it("keeps SideDialog non-modal with untrapped focus, ignores outside clicks, and restores opener focus", async () => {
    function SideDialogHarness() {
      const [open, setOpen] = React.useState(false);
      return (
        <>
          <button type="button">Background workspace control</button>
          <button type="button" onClick={() => setOpen(true)}>
            Open inspector
          </button>
          <SideDialog
            open={open}
            onOpenChange={setOpen}
            title="Post inspector"
            description="Inspect post details alongside the workspace."
          >
            <button type="button">Inside inspector</button>
          </SideDialog>
        </>
      );
    }

    const { container } = render(<SideDialogHarness />);
    const background = screen.getByRole("button", { name: "Background workspace control" });
    const opener = screen.getByRole("button", { name: "Open inspector" });
    const focusSpy = vi.spyOn(opener, "focus");

    opener.focus();
    fireEvent.click(opener);

    const dialog = await screen.findByRole("dialog", { name: "Post inspector" });
    expect(dialog).not.toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAttribute("data-side-dialog");
    expect(dialog).toHaveAttribute("data-state", "open");
    await waitFor(() => expect(dialog).toHaveFocus());

    background.focus();
    expect(background).toHaveFocus();
    fireEvent.pointerDown(background, { button: 0 });
    fireEvent.pointerUp(background, { button: 0 });
    fireEvent.click(background);
    expect(screen.getByRole("dialog", { name: "Post inspector" })).toBeInTheDocument();

    await expectAxeClean(container);

    const inside = screen.getByRole("button", { name: "Inside inspector" });
    inside.focus();
    fireEvent.keyDown(inside, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(opener).toHaveFocus();
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("renders NavigationDialogContent with accessible title, close button, and axe-core clean markup", async () => {
    function NavigationHarness() {
      const [open, setOpen] = React.useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open menu
          </button>
          <CenterDialog open={open} onOpenChange={setOpen}>
            <NavigationDialogContent
              id="mobile-nav"
              title="Workspace navigation"
              closeLabel="Close navigation menu"
            >
              <nav aria-label="Mobile sections">
                <a href="#posts">Posts</a>
              </nav>
            </NavigationDialogContent>
          </CenterDialog>
        </>
      );
    }

    const { container } = render(<NavigationHarness />);
    const opener = screen.getByRole("button", { name: "Open menu" });
    const focusSpy = vi.spyOn(opener, "focus");

    opener.focus();
    fireEvent.click(opener);

    const dialog = await screen.findByRole("dialog", { name: "Workspace navigation" });
    expect(dialog).toHaveAttribute("id", "mobile-nav");
    expect(dialog).toHaveAttribute("data-navigation-panel");
    expect(dialog).toHaveAttribute("data-state", "open");
    await waitFor(() => expect(dialog).toHaveFocus());

    await expectAxeClean(container);

    fireEvent.click(screen.getByRole("button", { name: "Close navigation menu" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(opener).toHaveFocus();
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("arbitrates Escape across nested CenterAlertDialog, DropdownMenu, and Popover layers", async () => {
    function NestedStackHarness() {
      const [centerOpen, setCenterOpen] = React.useState(true);
      const [alertOpen, setAlertOpen] = React.useState(false);
      const [sideOpen, setSideOpen] = React.useState(false);

      return (
        <>
          <button type="button" onClick={() => setSideOpen(true)}>
            Open side drawer
          </button>
          <CenterDialog open={centerOpen} onOpenChange={setCenterOpen}>
            <CenterDialogContent>
              <CenterDialogHeader>
                <CenterDialogTitle>Parent editor</CenterDialogTitle>
              </CenterDialogHeader>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button">Editor actions</Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent aria-label="Editor actions">
                  <DropdownMenuItem>Duplicate draft</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <Button type="button" onClick={() => setAlertOpen(true)}>
                Delete draft
              </Button>
              <CenterAlertDialog open={alertOpen} onOpenChange={setAlertOpen}>
                <CenterAlertDialogContent>
                  <CenterAlertDialogHeader>
                    <CenterAlertDialogTitle>Delete draft?</CenterAlertDialogTitle>
                    <CenterAlertDialogDescription>
                      This removes the draft.
                    </CenterAlertDialogDescription>
                  </CenterAlertDialogHeader>
                  <CenterAlertDialogFooter>
                    <CenterAlertDialogCancel>Keep draft</CenterAlertDialogCancel>
                    <CenterAlertDialogAction>Confirm delete</CenterAlertDialogAction>
                  </CenterAlertDialogFooter>
                </CenterAlertDialogContent>
              </CenterAlertDialog>
            </CenterDialogContent>
          </CenterDialog>
          <SideDialog open={sideOpen} onOpenChange={setSideOpen} title="Side drawer">
            <Popover>
              <PopoverTrigger asChild>
                <Button type="button">Open quick info</Button>
              </PopoverTrigger>
              <PopoverContent aria-label="Quick info">
                <button type="button">Popover action</button>
              </PopoverContent>
            </Popover>
          </SideDialog>
        </>
      );
    }

    render(<NestedStackHarness />);

    const menuTrigger = await screen.findByRole("button", { name: "Editor actions" });
    fireEvent.click(menuTrigger);
    const menuItem = await screen.findByRole("menuitem", { name: "Duplicate draft" });
    fireEvent.keyDown(menuItem, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(screen.getByRole("dialog", { name: "Parent editor" })).toBeInTheDocument();
    expect(menuTrigger).toHaveFocus();

    const deleteButton = screen.getByRole("button", { name: "Delete draft" });
    deleteButton.focus();
    fireEvent.click(deleteButton);
    const alertDialog = await screen.findByRole("alertdialog", { name: "Delete draft?" });
    fireEvent.keyDown(alertDialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(screen.getByRole("dialog", { name: "Parent editor" })).toBeInTheDocument();
    expect(deleteButton).toHaveFocus();

    fireEvent.keyDown(screen.getByRole("dialog", { name: "Parent editor" }), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Open side drawer" }));
    const sideDialog = await screen.findByRole("dialog", { name: "Side drawer" });
    await waitFor(() => expect(sideDialog).toHaveFocus());
    const popoverTrigger = screen.getByRole("button", { name: "Open quick info" });
    popoverTrigger.focus();
    fireEvent.click(popoverTrigger);
    const popoverAction = await screen.findByRole("button", { name: "Popover action" });
    await waitFor(() => expect(popoverAction).toHaveFocus());

    fireEvent.keyDown(popoverAction, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Quick info" })).not.toBeInTheDocument(),
    );
    expect(sideDialog).toBeInTheDocument();
    await waitFor(() => expect(popoverTrigger).toHaveFocus());

    fireEvent.keyDown(popoverTrigger, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("supports caller onEscapeKeyDown and onInteractOutside dismissal guards on CenterDialogContent", async () => {
    const onEscapeKeyDown = vi.fn();
    const onInteractOutside = vi.fn();

    function GuardedDialog() {
      const [open, setOpen] = React.useState(true);
      const [busy, setBusy] = React.useState(true);
      return (
        <CenterDialog open={open} onOpenChange={setOpen}>
          <CenterDialogContent
            onEscapeKeyDown={(event) => {
              onEscapeKeyDown(event);
              if (busy) event.preventDefault();
            }}
            onInteractOutside={(event) => {
              onInteractOutside(event);
              if (busy) event.preventDefault();
            }}
          >
            <CenterDialogHeader>
              <CenterDialogTitle>Guarded dialog</CenterDialogTitle>
            </CenterDialogHeader>
            <button type="button" onClick={() => setBusy(false)}>
              Finish work
            </button>
          </CenterDialogContent>
        </CenterDialog>
      );
    }

    render(<GuardedDialog />);
    const dialog = await screen.findByRole("dialog", { name: "Guarded dialog" });
    const backdrop = document.querySelector("[data-dialog-backdrop]");
    if (!(backdrop instanceof HTMLElement)) throw new Error("backdrop missing");

    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onEscapeKeyDown).toHaveBeenCalledTimes(1);
    expect(onEscapeKeyDown.mock.calls[0]?.[0]).toBeInstanceOf(KeyboardEvent);
    expect(screen.getByRole("dialog", { name: "Guarded dialog" })).toBeInTheDocument();

    fireEvent.pointerDown(backdrop, { button: 0 });
    fireEvent.pointerUp(backdrop, { button: 0 });
    fireEvent.click(backdrop);
    expect(onInteractOutside).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("dialog", { name: "Guarded dialog" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Finish work" }));
    fireEvent.pointerDown(backdrop, { button: 0 });
    fireEvent.pointerUp(backdrop, { button: 0 });
    fireEvent.click(backdrop);
    expect(onInteractOutside).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("focuses CenterAlertDialogCancel by default even when Action precedes it in DOM order", async () => {
    render(
      <CenterAlertDialog open onOpenChange={() => undefined}>
        <CenterAlertDialogContent>
          <CenterAlertDialogHeader>
            <CenterAlertDialogTitle>Confirm order</CenterAlertDialogTitle>
            <CenterAlertDialogDescription>Action comes first in DOM.</CenterAlertDialogDescription>
          </CenterAlertDialogHeader>
          <CenterAlertDialogFooter>
            <CenterAlertDialogAction>Delete</CenterAlertDialogAction>
            <CenterAlertDialogCancel>Keep</CenterAlertDialogCancel>
          </CenterAlertDialogFooter>
        </CenterAlertDialogContent>
      </CenterAlertDialog>,
    );

    const cancelButton = await screen.findByRole("button", { name: "Keep" });
    await waitFor(() => expect(cancelButton).toHaveFocus());
  });

  it("respects onCloseAutoFocus veto without restoring focus to the opener", async () => {
    function VetoCloseFocusDialog() {
      const [open, setOpen] = React.useState(false);
      return (
        <div>
          <button type="button" onClick={() => setOpen(true)}>
            Open veto dialog
          </button>
          <CenterDialog open={open} onOpenChange={setOpen}>
            <CenterDialogContent
              onCloseAutoFocus={(event) => {
                event.preventDefault();
              }}
            >
              <CenterDialogHeader>
                <CenterDialogTitle>Veto close focus</CenterDialogTitle>
              </CenterDialogHeader>
              <input aria-label="Field" />
            </CenterDialogContent>
          </CenterDialog>
        </div>
      );
    }

    render(<VetoCloseFocusDialog />);
    const opener = screen.getByRole("button", { name: "Open veto dialog" });
    opener.focus();
    fireEvent.click(opener);
    const input = await screen.findByLabelText("Field");
    await waitFor(() => expect(input).toHaveFocus());

    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(opener).not.toHaveFocus();
  });

  it("keeps CenterDialog content ref stable across controlled parent re-renders", async () => {
    const refCalls: (HTMLDivElement | null)[] = [];
    const onRef = (node: HTMLDivElement | null) => {
      refCalls.push(node);
    };

    function ControlledFormDialog() {
      const [text, setText] = React.useState("");
      return (
        <CenterDialog open onOpenChange={() => undefined}>
          <CenterDialogContent ref={onRef}>
            <CenterDialogHeader>
              <CenterDialogTitle>Form dialog</CenterDialogTitle>
            </CenterDialogHeader>
            <input
              aria-label="Queue name"
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          </CenterDialogContent>
        </CenterDialog>
      );
    }

    render(<ControlledFormDialog />);
    const input = await screen.findByLabelText("Queue name");
    const callsAfterMount = refCalls.length;

    fireEvent.change(input, { target: { value: "A" } });
    fireEvent.change(input, { target: { value: "AB" } });
    fireEvent.change(input, { target: { value: "ABC" } });

    expect(refCalls.slice(callsAfterMount)).toEqual([]);
    expect(refCalls.at(-1)).toBe(screen.getByRole("dialog", { name: "Form dialog" }));
  });
});
