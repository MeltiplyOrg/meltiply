export {};

declare global {
  var __UI_SDK_STRICT__: boolean | undefined;
}

function hasSupportsMethod(value: typeof globalThis.CSS): value is typeof globalThis.CSS {
  return typeof value.supports === "function";
}

if (typeof window !== "undefined") {
  globalThis.__UI_SDK_STRICT__ = true;

  HTMLElement.prototype.showPopover = function showPopover() {};
  HTMLElement.prototype.hidePopover = function hidePopover() {};
  Element.prototype.getAnimations = () => [];
  Element.prototype.scrollIntoView = function scrollIntoView() {};
  Element.prototype.checkVisibility = () => true;
  const emptyRects: DOMRect[] = [];
  const emptyRectList: DOMRectList = {
    length: 0,
    item: () => null,
    [Symbol.iterator]: () => emptyRects[Symbol.iterator](),
  };
  Element.prototype.getClientRects = () => emptyRectList;
  document.elementFromPoint = () => null;
  document.elementsFromPoint = () => [];

  globalThis.ResizeObserver ??= class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  };

  if (typeof globalThis.CSS === "undefined") {
    Object.defineProperty(globalThis, "CSS", {
      configurable: true,
      writable: true,
      value: { supports: () => false },
    });
  } else if (!hasSupportsMethod(globalThis.CSS)) {
    globalThis.CSS.supports = () => false;
  }

  if (typeof window.PointerEvent === "undefined") {
    class JsdomPointerEvent extends window.MouseEvent {
      readonly pointerId: number;
      readonly pointerType: string;
      readonly isPrimary: boolean;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 0;
        this.pointerType = init.pointerType ?? "mouse";
        this.isPrimary = init.isPrimary ?? true;
      }
    }
    Object.defineProperty(window, "PointerEvent", {
      configurable: true,
      writable: true,
      value: JsdomPointerEvent,
    });
    Object.defineProperty(globalThis, "PointerEvent", {
      configurable: true,
      writable: true,
      value: JsdomPointerEvent,
    });
  }

  const popoverStyle = document.createElement("style");
  popoverStyle.textContent = "[popover]:not([hidden]) { display: block !important }";
  document.head.append(popoverStyle);
}
