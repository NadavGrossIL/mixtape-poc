// Shared by ErrorAlert (a failure line that just landed) and PressedPanel
// (the OPEN IN SPOTIFY block a save just mounted).
//
// Scroll something that just mounted into view and move focus onto it, so
// eye and screen reader land in the same place. Smooth unless the visitor
// asked for less motion; focus without a second, instant scroll.
//
// Not when it is already in full view (2026-11-29): on a laptop these land
// in the panel beside the card, on screen already, and centring them jumped
// the page for nothing. "In full view" keeps clear of the bottom
// `COVERED_BOTTOM` px, where a phone's sticky save dock may sit over it.
export const COVERED_BOTTOM = 120;

export function inFullView(
  rect: { top: number; bottom: number },
  viewportHeight: number,
  coveredBottom = COVERED_BOTTOM
): boolean {
  return rect.top >= 0 && rect.bottom <= viewportHeight - coveredBottom;
}

export function bringIntoView(scrollTo: HTMLElement, focusOn: HTMLElement = scrollTo) {
  if (!inFullView(scrollTo.getBoundingClientRect(), window.innerHeight)) {
    const reduce =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    scrollTo.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
  }
  focusOn.focus({ preventScroll: true });
}
