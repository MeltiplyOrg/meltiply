// @vitest-environment jsdom
import type { ReactElement } from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { useReducedMotion } from "motion/react";
import { useReducedMotionPreference } from "@meltiply/ui/use-reduced-motion";

type Listener = (event: MediaQueryListEvent) => void;

function installReducedMotionPreference(initial: boolean) {
  const listeners = new Set<Listener>();
  let matches = initial;
  const media: MediaQueryList = {
    get matches() {
      return matches;
    },
    media: "(prefers-reduced-motion: reduce)",
    onchange: null,
    addEventListener: (_type: string, listener: EventListenerOrEventListenerObject | null) => {
      if (typeof listener === "function") listeners.add(listener);
    },
    removeEventListener: (_type: string, listener: EventListenerOrEventListenerObject | null) => {
      if (typeof listener === "function") listeners.delete(listener);
    },
    addListener: (listener: Listener | null) => {
      if (listener) listeners.add(listener);
    },
    removeListener: (listener: Listener | null) => {
      if (listener) listeners.delete(listener);
    },
    dispatchEvent: () => true,
  };
  const original = window.matchMedia;
  window.matchMedia = (query: string) => {
    if (!["(prefers-reduced-motion: reduce)", "(prefers-reduced-motion)"].includes(query)) {
      throw new Error(`unexpected media query: ${query}`);
    }
    return media;
  };
  return {
    set(next: boolean) {
      matches = next;
      act(() => {
        for (const listener of listeners) listener({ matches: next } as MediaQueryListEvent);
      });
    },
    restore() {
      window.matchMedia = original;
    },
  };
}

function PreferenceProbe(): ReactElement {
  return <span data-testid="preference">{String(useReducedMotionPreference())}</span>;
}

function MotionPreferenceProbe(): ReactElement {
  return <span data-testid="motion-preference">{String(useReducedMotion())}</span>;
}

afterEach(() => {
  cleanup();
});

describe("reduced-motion preference", () => {
  it("re-renders when the operating system preference changes after mount", () => {
    const media = installReducedMotionPreference(false);
    try {
      render(<PreferenceProbe />);
      expect(screen.getByTestId("preference")).toHaveTextContent("false");

      media.set(true);
      expect(screen.getByTestId("preference")).toHaveTextContent("true");

      media.set(false);
      expect(screen.getByTestId("preference")).toHaveTextContent("false");
    } finally {
      media.restore();
    }
  });

  it("reads Motion's hook from the initial operating system preference", () => {
    const media = installReducedMotionPreference(true);
    try {
      render(<MotionPreferenceProbe />);
      expect(screen.getByTestId("motion-preference")).toHaveTextContent("true");
    } finally {
      media.restore();
    }
  });

  it("keeps a safe false snapshot for server rendering", () => {
    expect(renderToStaticMarkup(<PreferenceProbe />)).toContain("false");
  });
});
