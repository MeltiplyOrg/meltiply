import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { LazyMotion, domAnimation, m } from "motion/react";
import { cn } from "@meltiply/ui/utils";
import { useReducedMotionPreference } from "./use-reduced-motion";

const ACTIVE_ATTRIBUTES = [
  "data-highlighted",
  "data-focused",
  "data-hovered",
  "data-state",
  "aria-pressed",
  "aria-checked",
  "aria-selected",
  "data-selected",
];

const useMeasureEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

interface ItemBox {
  top: number;
  left: number;
  width: number;
  height: number;
}

interface Travel {
  x: number;
  y: number;
  scaleX: number;
}

const SETTLED: Travel = { x: 0, y: 0, scaleX: 1 };

const BOX_EPSILON = 0.01;

function isSameBox(a: ItemBox, b: ItemBox): boolean {
  return (
    Math.abs(a.top - b.top) < BOX_EPSILON &&
    Math.abs(a.left - b.left) < BOX_EPSILON &&
    Math.abs(a.width - b.width) < BOX_EPSILON &&
    Math.abs(a.height - b.height) < BOX_EPSILON
  );
}

function measureRelativeBox(parent: HTMLElement, item: HTMLElement): ItemBox {
  const parentRect = parent.getBoundingClientRect();
  const itemRect = item.getBoundingClientRect();
  return {
    top: itemRect.top - parentRect.top + parent.scrollTop,
    left: itemRect.left - parentRect.left + parent.scrollLeft,
    width: itemRect.width,
    height: itemRect.height,
  };
}

function findActiveItem(container: HTMLElement, activeSelector: string): HTMLElement | null {
  for (const raw of activeSelector.split(",")) {
    const selector = raw.trim();
    if (!selector) continue;
    const match = container.querySelector<HTMLElement>(selector);
    if (match) return match;
  }
  return null;
}

interface ContainerSubscriptionOptions {
  container: HTMLElement;
  itemSelector: string;
  activeSelector: string;
  deferUntilInteraction: boolean;
  mountedRef: React.RefObject<boolean>;
  hasInteractedRef: React.RefObject<boolean>;
  activeItemRef: React.RefObject<HTMLElement | null>;
  resizeObserverRef: React.RefObject<ResizeObserver | null>;
  commit: (item: HTMLElement | null, moves: boolean) => void;
}

function attachInteractionListeners(
  container: HTMLElement,
  itemSelector: string,
  hasInteractedRef: React.RefObject<boolean>,
  activeItemRef: React.RefObject<HTMLElement | null>,
  commit: (item: HTMLElement | null, moves: boolean) => void,
): () => void {
  const interactionRoot =
    container.closest<HTMLElement>(
      "[data-slot='menu-content'], [data-slot='select-content'], [data-radix-popper-content-wrapper]",
    ) ??
    container.parentElement ??
    container;
  const handlePointerMove = (event: PointerEvent) => {
    hasInteractedRef.current = true;
    const item =
      document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>(itemSelector) ??
      null;
    if (!item || !container.contains(item) || item === activeItemRef.current) return;
    commit(item, true);
  };
  const handlePointerLeave = () => {
    hasInteractedRef.current = false;
    commit(null, false);
  };
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.target instanceof Node && interactionRoot.contains(event.target)) {
      hasInteractedRef.current = true;
    }
  };
  container.addEventListener("pointermove", handlePointerMove);
  container.addEventListener("pointerleave", handlePointerLeave);
  document.addEventListener("keydown", handleKeyDown);
  return () => {
    container.removeEventListener("pointermove", handlePointerMove);
    container.removeEventListener("pointerleave", handlePointerLeave);
    document.removeEventListener("keydown", handleKeyDown);
  };
}

function subscribeHighlightContainer({
  container,
  itemSelector,
  activeSelector,
  deferUntilInteraction,
  mountedRef,
  hasInteractedRef,
  activeItemRef,
  resizeObserverRef,
  commit,
}: ContainerSubscriptionOptions): () => void {
  const syncActive = () => {
    const item = findActiveItem(container, activeSelector);
    if (item) commit(item, item !== activeItemRef.current);
  };
  const remeasure = () => {
    if (activeItemRef.current) commit(activeItemRef.current, false);
  };
  const observer = new MutationObserver(() => {
    if (deferUntilInteraction && !hasInteractedRef.current) return;
    syncActive();
  });
  observer.observe(container, {
    attributes: true,
    attributeFilter: ACTIVE_ATTRIBUTES,
    childList: true,
    characterData: true,
    subtree: true,
  });
  if (typeof ResizeObserver !== "undefined" && resizeObserverRef.current === null) {
    resizeObserverRef.current = new ResizeObserver(remeasure);
  }
  resizeObserverRef.current?.observe(container);
  container.addEventListener("scroll", remeasure, { passive: true });
  window.addEventListener("resize", remeasure);
  const remeasureIfMounted = () => {
    if (mountedRef.current) remeasure();
  };
  document.fonts?.ready.then(remeasureIfMounted, remeasureIfMounted);
  let detachInteraction: (() => void) | null = null;
  if (deferUntilInteraction) {
    detachInteraction = attachInteractionListeners(
      container,
      itemSelector,
      hasInteractedRef,
      activeItemRef,
      commit,
    );
  } else {
    syncActive();
  }
  return () => {
    mountedRef.current = false;
    observer.disconnect();
    resizeObserverRef.current?.disconnect();
    resizeObserverRef.current = null;
    container.removeEventListener("scroll", remeasure);
    window.removeEventListener("resize", remeasure);
    detachInteraction?.();
  };
}

const TRAVEL_SPRING = { type: "spring", stiffness: 450, damping: 32, mass: 0.8 } as const;

const NO_TRAVEL = { duration: 0 } as const;

export interface SlidingHighlightProps {
  containerRef: React.RefObject<HTMLElement | null>;
  itemSelector?: string;
  activeSelector?: string;
  axis?: "x" | "y";
  deferUntilInteraction?: boolean;
  className?: string;
}

interface HighlightMotion {
  box: ItemBox;
  travel: Travel;
  travelling: boolean;
  pending: ItemBox | null;
}

function resolveHighlightMotion(
  axis: "x" | "y",
  nextBox: ItemBox,
  anchor: ItemBox | null,
  moves: boolean,
): HighlightMotion {
  const travelling = moves && anchor !== null && anchor.width > BOX_EPSILON;
  if (!travelling || !anchor) {
    return {
      box: nextBox,
      travel: axis === "y" ? { x: 0, y: nextBox.top, scaleX: 1 } : SETTLED,
      travelling: false,
      pending: null,
    };
  }
  if (axis === "y") {
    return {
      box: nextBox,
      travel: { x: 0, y: nextBox.top, scaleX: 1 },
      travelling: true,
      pending: null,
    };
  }
  return {
    box: anchor,
    travel: { x: nextBox.left - anchor.left, y: 0, scaleX: nextBox.width / anchor.width },
    travelling: true,
    pending: nextBox,
  };
}

function useSlidingHighlightController({
  containerRef,
  itemSelector,
  activeSelector,
  axis,
  deferUntilInteraction,
}: Required<
  Pick<
    SlidingHighlightProps,
    "containerRef" | "itemSelector" | "activeSelector" | "axis" | "deferUntilInteraction"
  >
>) {
  const mountedRef = useRef(true);
  const [box, setBox] = useState<ItemBox | null>(null);
  const [travel, setTravel] = useState<Travel>(SETTLED);
  const [isTravelling, setIsTravelling] = useState(false);
  const [isVisible, setIsVisible] = useState(false);
  const highlightRef = useRef<HTMLDivElement | null>(null);
  const activeItemRef = useRef<HTMLElement | null>(null);
  const anchorRef = useRef<ItemBox | null>(null);
  const targetRef = useRef<ItemBox | null>(null);
  const pendingRef = useRef<ItemBox | null>(null);
  const travelRef = useRef<Travel>(SETTLED);
  const hasInteractedRef = useRef(false);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);

  const resolveContainer = useCallback(
    (): HTMLElement | null => containerRef.current ?? highlightRef.current?.parentElement ?? null,
    [containerRef],
  );

  const commitGeometry = useCallback(
    (nextBox: ItemBox | null, nextTravel: Travel, travelling: boolean) => {
      anchorRef.current = nextBox;
      travelRef.current = nextTravel;
      setBox(nextBox);
      setTravel(nextTravel);
      setIsTravelling(travelling);
    },
    [],
  );

  const commit = useCallback(
    (item: HTMLElement | null, moves: boolean) => {
      const container = resolveContainer();
      if (!container || !item || !container.contains(item)) {
        activeItemRef.current = null;
        targetRef.current = null;
        pendingRef.current = null;
        commitGeometry(null, SETTLED, false);
        setIsVisible(false);
        return;
      }
      const nextBox = measureRelativeBox(highlightRef.current?.parentElement ?? container, item);
      if (!moves && targetRef.current && isSameBox(targetRef.current, nextBox)) return;
      targetRef.current = nextBox;
      activeItemRef.current = item;
      resizeObserverRef.current?.observe(item);
      setIsVisible(true);
      const motion = resolveHighlightMotion(axis, nextBox, anchorRef.current, moves);
      pendingRef.current = motion.pending;
      commitGeometry(motion.box, motion.travel, motion.travelling);
    },
    [axis, commitGeometry, resolveContainer],
  );

  const handleTravelComplete = useCallback(() => {
    const pending = pendingRef.current;
    const anchor = anchorRef.current;
    if (axis !== "x" || !pending || !anchor) return;
    if (Math.abs(travelRef.current.x - (pending.left - anchor.left)) > BOX_EPSILON) return;
    if (Math.abs(travelRef.current.scaleX - pending.width / anchor.width) > BOX_EPSILON) return;
    pendingRef.current = null;
    commitGeometry(pending, SETTLED, false);
  }, [axis, commitGeometry]);

  useMeasureEffect(() => {
    mountedRef.current = true;
    const container = resolveContainer();
    if (!container) return;
    return subscribeHighlightContainer({
      container,
      itemSelector,
      activeSelector,
      deferUntilInteraction,
      mountedRef,
      hasInteractedRef,
      activeItemRef,
      resizeObserverRef,
      commit,
    });
  }, [activeSelector, commit, deferUntilInteraction, itemSelector, resolveContainer]);

  return { highlightRef, box, travel, isTravelling, isVisible, handleTravelComplete };
}

export function SlidingHighlight({
  containerRef,
  itemSelector = "[data-dropdown-item]",
  activeSelector = "[data-highlighted]",
  axis = "y",
  deferUntilInteraction = false,
  className,
}: SlidingHighlightProps) {
  const prefersReducedMotion = useReducedMotionPreference();
  const travelTransition = prefersReducedMotion ? NO_TRAVEL : TRAVEL_SPRING;
  const { highlightRef, box, travel, isTravelling, isVisible, handleTravelComplete } =
    useSlidingHighlightController({
      containerRef,
      itemSelector,
      activeSelector,
      axis,
      deferUntilInteraction,
    });

  return (
    <LazyMotion features={domAnimation} strict>
      <m.div
        ref={highlightRef}
        aria-hidden
        className={cn(
          "pointer-events-none absolute z-0 rounded-control border border-line-soft bg-hover shadow-xs",
          axis === "x" && "origin-left",
          className,
        )}
        style={
          axis === "y"
            ? {
                top: 0,
                left: box?.left ?? 0,
                width: box?.width ?? 0,
                height: box?.height ?? 0,
              }
            : { left: box?.left ?? 0, width: box?.width ?? 0 }
        }
        initial={false}
        animate={{
          x: travel.x,
          y: travel.y,
          scaleX: travel.scaleX,
          opacity: isVisible && box ? 1 : 0,
        }}
        transition={{
          x: isTravelling ? travelTransition : NO_TRAVEL,
          y: isTravelling ? travelTransition : NO_TRAVEL,
          scaleX: isTravelling ? travelTransition : NO_TRAVEL,
          opacity: { duration: 0.14, ease: "easeOut" },
        }}
        onAnimationComplete={handleTravelComplete}
      />
    </LazyMotion>
  );
}
