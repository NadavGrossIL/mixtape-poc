import { createContext, type ReactNode, useEffect, useState } from "react";
import { type HoodPlace, hoodLabel } from "../underTheHood";

// "Under the hood": the run panel's detail behind one labelled control. The
// toggle's words are the same open or closed — "How it was made" — and its
// chevron and aria-expanded say which. The region opens below it, so nothing
// above moves. Its content is unmounted when closed, so it leaves the tab
// order and the accessibility tree, not only the screen.

export function HoodToggle({
  place,
  open,
  onToggle,
  controls,
  className = "",
  count = null,
}: {
  place: HoodPlace;
  open: boolean;
  onToggle: (open: boolean) => void;
  controls: string;
  className?: string;
  // "6 steps": plain text beside the name, never part of it
  count?: string | null;
}) {
  return (
    <button
      type="button"
      className={"hood-toggle" + (className ? ` ${className}` : "")}
      aria-expanded={open}
      aria-controls={controls}
      onClick={() => onToggle(!open)}
    >
      <span className="hood-label">{hoodLabel(place, open)}</span>
      {count && <span className="hood-count">{count}</span>}
      <span className="hood-chevron" aria-hidden />
    </button>
  );
}

// "How it was made" is open, for the card's rows (TrackRow's source line).
// Provided by App from the same state the toggle flips, so the rows and the
// region below change in ONE React commit.
export const HoodOpenContext = createContext(false);

// One motion for the region and the card's source lines: both are CSS
// transitions on the same tokens (--hood-dur, --hood-ease, run-panel.css),
// started by the same commit, so the card and the sheet move together.
// @starting-style gives the region's first open frame the collapsed values;
// mounting it collapsed and then opening it would start two frames late.
// Closing keeps the children mounted (inert, aria-hidden) until the height
// has eased shut. Only on the visitor's own toggle: mounted open it is simply
// open; under reduced motion, or on a phone, open and shut are instant.
type Motion = "opening" | "closing" | null;
const MOVES = "(min-width: 1120px) and (prefers-reduced-motion: no-preference)";
const moves = () => typeof window !== "undefined" && window.matchMedia(MOVES).matches;

export function HoodRegion({ open, id, children }: { open: boolean; id: string; children: ReactNode }) {
  // set during render, not in an effect: the commit that flips `open` is
  // the one that starts the motion (an effect would paint a frame first)
  const [motion, setMotion] = useState<Motion>(null);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    setMotion(moves() ? (open ? "opening" : "closing") : null);
  }
  // transitionend can be skipped (a hidden tab, a cancelled transition);
  // well past the 280ms, so it never cuts a running transition short
  useEffect(() => {
    if (!motion) return;
    const t = window.setTimeout(() => setMotion(null), 1200);
    return () => window.clearTimeout(t);
  }, [motion]);

  if (!open && motion !== "closing") return <div id={id} className="hood" hidden />;
  return (
    <div
      id={id}
      className={"hood" + (open ? " is-open" : " is-closing") + (motion ? " is-moving" : " is-settled")}
      aria-hidden={open ? undefined : true}
      // not reachable while it eases shut
      inert={!open}
      // the steps' own transitions bubble here too; only the region's height ends it
      onTransitionEnd={(e) => {
        if (e.target === e.currentTarget && e.propertyName === "grid-template-rows") setMotion(null);
      }}
    >
      <div className="hood-inner">{children}</div>
    </div>
  );
}
