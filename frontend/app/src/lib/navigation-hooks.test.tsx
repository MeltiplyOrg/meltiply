// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { useLocation } from "@tanstack/react-router";

import { TestMemoryRouter } from "@/test/router";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { useWorkspaceNavigate } from "./navigation";

afterEach(cleanup);

const router = ({ children }: { children: ReactNode }) => (
  <TestMemoryRouter>{children}</TestMemoryRouter>
);

describe("useWorkspaceNavigate", () => {
  it.each([
    ["no search", undefined, "/queues"],
    ["a search that starts with ?", { search: "?post=1" }, "/queues?post=1"],
    ["a search without ?", { search: "post=1" }, "/queues?post=1"],
  ])("%s", (_example, options, href) => {
    const { result } = renderHook(
      () => ({ navigate: useWorkspaceNavigate(), location: useLocation() }),
      { wrapper: router },
    );

    act(() => result.current.navigate("queues", options));

    expect(`${result.current.location.pathname}${result.current.location.searchStr}`).toEqual(href);
  });
});
