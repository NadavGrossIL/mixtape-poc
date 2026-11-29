import { type RefObject, useEffect, useState } from "react";
import StudioChatter, { type ChatterPool } from "./StudioChatter";
import { formatAt, formatClock } from "../runLog";

// The run's status block (2026-11-29, design spec §A.1–A.2): what the curator
// is doing (the headline: the phase only), how far it has got (the counts),
// how long it has taken (the clock, compact only), and STOP on the same row — the control
// sits on the line whose state it changes. The flavour line goes under the
// counts in its own voice (Georgia italic, StudioChatter "aside"), so it can
// never be read as an event.
//
// variant "panel": the run panel's block on a laptop — the 32px disc, a 20px
// headline and STOP. variant "compact": one 15px line and the
// aside, no disc, no STOP (the refine area, where REFINE itself turns into
// STOP beside the input that started it).
//
// Panel: no clock (2026-11-29, the owner: the live line under the headline
// already shows it is working; the open step list's header has the time).
// Stop (outlined, not the Save look) stays right-aligned — the headline
// takes the row's free width.
//
// Compact: the clock is one clock (runLog.ts): floor(performance.now() − startedAt −
// skew) while the run goes; the moment it ends the same element shows the
// run's total in tenths ("25.4s") — the frozen clock is replaced, never shown
// beside the total, so the two can't disagree.
export interface RunStatusProps {
  variant: "panel" | "compact";
  headline: string; // "Picking the songs" / refine: "Changing the songs"
  counts: string; // "7 searches · 3 of 8 written" / refine: "2 changed"
  startedAt: number | null; // performance.now() origin; null → no clock
  skew: number; // from the RunLog; clock = floor(performance.now() − startedAt − skew)
  frozenTotalMs?: number | null; // set at end: the clock element shows formatSeconds(total) instead
  chatter: ChatterPool | null; // flavour aside under the counts; null → none
  onStop?: () => void; // panel only; omitted once the run is over (S1)
  // accepted for older callers; a run that is over passes no onStop instead
  stopDisabled?: boolean;
  headingRef?: RefObject<HTMLHeadingElement>; // panel: focused on run start
  // the disc beside the headline (panel). Off for a jam run: the composer's
  // area already shows the run is on.
  disc?: boolean;
  // STOP's accessible name; a refine's says what it stops
  stopLabel?: string;
  // panel (2026-11-29, level 1): the plain line of what is happening now
  // (plainRun.ts liveLine), shown in the counts' place while the detail is
  // closed — one line either way, so opening the detail moves nothing
  live?: string;
}

// ticks at 4 Hz so the second flips within a quarter of the true moment; the
// text only changes once a second
function useClock(startedAt: number | null, skew: number, frozen: boolean): number | null {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (startedAt === null || frozen) return;
    setNow(performance.now());
    const id = window.setInterval(() => setNow(performance.now()), 250);
    return () => window.clearInterval(id);
  }, [startedAt, frozen]);
  if (startedAt === null) return null;
  return Math.max(0, now - startedAt - skew);
}

export default function RunStatus({
  variant,
  headline,
  counts,
  startedAt,
  skew,
  frozenTotalMs = null,
  chatter,
  onStop,
  stopDisabled = false,
  headingRef,
  disc = true,
  stopLabel = "Stop making this mixtape",
  live,
}: RunStatusProps) {
  const frozen = frozenTotalMs !== null && frozenTotalMs !== undefined;
  // compact only: the panel shows no clock, so it doesn't tick either
  const elapsed = useClock(variant === "compact" ? startedAt : null, skew, frozen);
  const clock = frozen ? formatAt(frozenTotalMs) : elapsed === null ? null : formatClock(elapsed);

  if (variant === "compact") {
    return (
      <div className="run-status run-status--compact">
        <p className="run-status-line">
          <span className="run-status-head">{headline}</span>
          {counts && <span className="run-status-counts"> · {counts}</span>}
          {clock && <span className="run-clock"> · {clock}</span>}
        </p>
        {chatter && <StudioChatter pool={chatter} variant="aside" />}
      </div>
    );
  }

  // the disc spins while the run goes and is removed (not frozen) when it ends
  const showDisc = disc && !frozen;
  return (
    <div className={"run-status run-status--panel" + (disc ? " run-status--disc" : "")}>
      <div className="run-status-row">
        {showDisc && <span className="spinner-disc run-disc" aria-hidden />}
        {disc && !showDisc && <span className="run-disc run-disc--done" aria-hidden />}
        <h2 className="run-headline" tabIndex={-1} ref={headingRef}>
          {headline}
        </h2>
        {onStop && (
          // outlined, not the Save look (2026-11-29): the one filled cream
          // button on a screen is its primary action, and stopping isn't
          <button
            type="button"
            className="btn-share run-stop"
            aria-label={stopLabel}
            aria-disabled={stopDisabled ? "true" : undefined}
            onClick={stopDisabled ? undefined : onStop}
          >
            <span className="run-stop-glyph" aria-hidden />
            Stop
          </button>
        )}
      </div>
      <p className={"run-counts" + (live ? " run-counts--live" : "")}>{live ?? counts}</p>
      {chatter && <StudioChatter pool={chatter} variant="aside" />}
    </div>
  );
}
