// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { useLocation } from "@tanstack/react-router";

import { renderTestRoutes } from "@/test/router";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@/app/providers", () => ({
  AppProviders: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/context/workspace.context", () => ({
  WorkspaceProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/channels/channel-assignment", () => ({
  ChannelAssignment: ({
    onClose,
    onSuccess,
    selectionId,
  }: {
    onClose: () => void;
    onSuccess: () => void;
    selectionId: string;
  }) => (
    <div data-testid="channel-assignment" data-selection-id={selectionId}>
      <button onClick={() => onSuccess()}>Assign channel</button>
      <button onClick={onClose}>Cancel</button>
    </div>
  ),
}));

import ChannelConnectRoute from "./channel-connect-route";

afterEach(cleanup);

function LocationProbe(): React.ReactElement {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.searchStr}`}</div>;
}

async function renderRoute(entry: string) {
  return renderTestRoutes(
    [
      { path: "/channels/connect", component: ChannelConnectRoute },
      { path: "/channels", component: LocationProbe },
    ],
    [entry],
  );
}

describe("Channel connect route", () => {
  it("renders only the assignment view for the callback's selection ticket", async () => {
    await renderRoute("/channels/connect?selection_id=ticket-1&provider=facebook");

    expect(screen.getByTestId("channel-assignment")).toHaveAttribute(
      "data-selection-id",
      "ticket-1",
    );
    expect(screen.queryByTestId("location")).not.toBeInTheDocument();
  });

  it("returns to Channels with the connected outcome after assignment", async () => {
    await renderRoute("/channels/connect?selection_id=ticket-1&provider=facebook");

    fireEvent.click(screen.getByRole("button", { name: "Assign channel" }));

    await waitFor(() =>
      expect(screen.getByTestId("location")).toHaveTextContent(
        "/channels?oauth=connected&provider=facebook",
      ),
    );
  });

  it("returns to Channels without an outcome when assignment is dismissed", async () => {
    await renderRoute("/channels/connect?selection_id=ticket-1&provider=facebook");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/channels"));
    expect(screen.getByTestId("location")).not.toHaveTextContent("oauth=");
  });

  it("leaves for Channels when the callback omitted a selection ticket", async () => {
    await renderRoute("/channels/connect?provider=facebook");

    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/channels"));
    expect(screen.queryByTestId("channel-assignment")).not.toBeInTheDocument();
  });
});
