// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { useLeaveGuard } from "./use-leave-guard";

afterEach(cleanup);

function renderGuard(blocked: boolean, saves: boolean) {
  const visited: string[] = [];
  const { result } = renderHook(() =>
    useLeaveGuard({
      blocked,
      onNavigate: (view) => visited.push(view),
      saveDraft: () => Promise.resolve(saves),
    }),
  );
  return { result, visited };
}

describe("composer leave guard", () => {
  it("navigates directly when nothing would be lost", () => {
    const { result, visited } = renderGuard(false, true);
    act(() => result.current.requestNavigate("queues"));
    expect(visited).toEqual(["queues"]);
    expect(result.current.isOpen).toBe(false);
  });

  it.each([
    [true, ["queues"]],
    [false, []],
  ])("leaves only after a successful save (%s)", async (saves, expected) => {
    const { result, visited } = renderGuard(true, saves);
    act(() => result.current.requestNavigate("queues"));
    expect(result.current.isOpen).toBe(true);
    await act(() => result.current.saveAndProceed());
    expect(visited).toEqual(expected);
    expect(result.current.isOpen).toBe(false);
  });
});
