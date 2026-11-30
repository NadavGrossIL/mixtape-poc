import { type ReactNode, useEffect, useState } from "react";
import { type HoodPlace, hoodLabel } from "../underTheHood";

// "Under the hood" (2026-11-29): the run panel's detail behind one labelled
// control. The toggle is a real button (aria-expanded, aria-controls) whose
// words are the same open or closed — "How it was made" — with a chevron
// that turns (aria-expanded says which). The region opens below it, so nothing above the
// region moves; it eases its height and opacity over ~200ms (none under
// reduced motion, run-panel.css) and is unmounted when closed: the chart,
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

// opening: mounted collapsed; expanding: easing open; open: settled
type Phase = "closed" | "opening" | "expanding" | "open" | "closing";
const reduced = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const EASE_MS = 200;

export function HoodRegion({ open, id, children }: { open: boolean; id: string; children: ReactNode }) {
  // mounted open when the preference already says open: no animation on a
  // page load or a new screen, only on the visitor's own click
  const [phase, setPhase] = useState<Phase>(open ? "open" : "closed");
  useEffect(() => {
    if (open && phase !== "closed" && phase !== "closing") return;
    if (!open && (phase === "closed" || phase === "closing")) return;
    if (reduced()) {
      setPhase(open ? "open" : "closed");
      return;
    }
    if (open) {
      setPhase("opening");
      // rendered collapsed first, then expanded on the next frame, so the
      // height has something to ease from
      let b = 0;
      const a = requestAnimationFrame(() => {
        b = requestAnimationFrame(() => setPhase("expanding"));
      });
      const t = window.setTimeout(() => setPhase("open"), EASE_MS + 60);
      return () => {
        cancelAnimationFrame(a);
        cancelAnimationFrame(b);
        window.clearTimeout(t);
      };
    }
    setPhase("closing");
    const t = window.setTimeout(() => setPhase("closed"), EASE_MS + 20);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (phase === "closed") return <div id={id} className="hood" hidden />;
  const expanded = phase === "open" || phase === "expanding";
  return (
    <div
      id={id}
      className={"hood" + (expanded ? " is-open" : "") + (phase === "open" ? " is-settled" : "")}
      // closing: still on screen for its fade, but no longer announced
      aria-hidden={phase === "closing" ? true : undefined}
    >
      <div className="hood-inner">{children}</div>
    </div>
  );
}
