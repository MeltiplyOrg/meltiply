export {};

declare global {
  var __UI_SDK_STRICT__: boolean | undefined;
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

  const popoverStyle = document.createElement("style");
  popoverStyle.textContent = "[popover]:not([hidden]) { display: block !important }";
  document.head.append(popoverStyle);
}
