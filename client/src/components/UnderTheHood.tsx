import { type ReactNode, useState } from "react";
import { type HoodPlace, hoodLabel } from "../underTheHood";

// "Under the hood" (2026-11-29): the run panel's detail behind one labelled
// control. The toggle is a real button (aria-expanded, aria-controls) whose
// words are the same open or closed — "How it was made" — with a chevron
// that turns (aria-expanded says which). The region opens below it, so nothing above the
// region moves; it fades in (see HoodRegion) and is unmounted when closed: the chart,
// its hidden table and the search list leave the tab order and the
// accessibility tree, not only the screen.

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

// Opens at its full height in one frame and fades in (2026-11-30): it used
// to ease its height over 200ms, starting two frames after the click, while
// the card's eight source lines (TrackRow) appeared at once — the card
// jumped, then the sheet followed a beat behind, re-rasterising the sheet
// every frame. Now both change in the same frame and only opacity moves
// (compositor-only); closing is instant. No fade under reduced motion
// (run-panel.css) and none when mounted open (a page load, a new screen):
// only on the visitor's own click.
export function HoodRegion({ open, id, children }: { open: boolean; id: string; children: ReactNode }) {
  // set during render, not in an effect, so the first open frame already
  // carries the fade (an effect would paint one frame at full opacity first)
  const [fade, setFade] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    setFade(open);
  }

  if (!open) return <div id={id} className="hood" hidden />;
  return (
    <div
      id={id}
      className={"hood is-open is-settled" + (fade ? " is-fading-in" : "")}
      // the steps' own animations bubble here too; only the region's ends the fade
      onAnimationEnd={(e) => e.target === e.currentTarget && setFade(false)}
    >
      <div className="hood-inner">{children}</div>
    </div>
  );
}
