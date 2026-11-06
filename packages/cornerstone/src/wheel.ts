/**
 * Ctrl+wheel over a viewer zooms the image (Cornerstone's Zoom tool, bound to the wheel with the
 * Ctrl modifier), never the page: the browser zooms the page on Ctrl+wheel (and on a trackpad's
 * pinch, which arrives as one) unless the listener cancels it, and Cornerstone's own wheel
 * listener ignores the smallest steps and is not on the overlays above the canvas.
 */
import { type RefObject, useEffect } from "react";

/** Keeps Ctrl+wheel over `element` from zooming the page. */
export function ctrlWheelZoom(element: HTMLElement): () => void {
  const listener = (event: WheelEvent) => {
    if (event.ctrlKey) event.preventDefault();
  };
  element.addEventListener("wheel", listener, { passive: false });
  return () => element.removeEventListener("wheel", listener);
}

/** {@link ctrlWheelZoom} over a viewer's root element while it is mounted. */
export function useCtrlWheel(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = ref.current;
    return element ? ctrlWheelZoom(element) : undefined;
  }, [ref]);
}
