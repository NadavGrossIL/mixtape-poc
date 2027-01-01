import { type RefObject } from "react";

// The run's status block: what the curator is doing (the headline, the phase
// only), how far it has got, and STOP on the same row, because the control
// sits on the line whose state it changes.
//
// "panel" is the run panel's block on a laptop. "compact" is one line with no
// STOP: a running refine, where REFINE itself turns into STOP beside the box.
//
// No clock in either: the live line already shows it is working.
export interface RunStatusProps {
  variant: "panel" | "compact";
  headline: string; // "Picking the songs" / refine: "Changing the songs"
  counts: string; // "7 searches · 3 of 8 written" / refine: "2 changed"
  // the rest is the panel's
  live?: string; // what is happening now (plainRun.ts liveLine), in the counts' place
  ended?: boolean; // the disc stops spinning
  onStop?: () => void; // omitted once the run is over
  headingRef?: RefObject<HTMLHeadingElement | null>; // focused on run start
  // the disc beside the headline. Off for a jam run: the composer's area
  // already shows the run is on.
  disc?: boolean;
}

export default function RunStatus({ variant, headline, counts, live, ended = false, onStop, headingRef, disc = true }: RunStatusProps) {
  if (variant === "compact") {
    return (
      <div className="run-status run-status--compact">
        <p className="run-status-line">
          <span className="spinner-disc run-disc run-disc--small" aria-hidden />
          <span className="run-status-head">{headline}</span>
          {counts && <span className="run-status-counts"> · {counts}</span>}
        </p>
      </div>
    );
  }

  return (
    <div className={"run-status run-status--panel" + (disc ? " run-status--disc" : "")}>
      <div className="run-status-row">
        {disc && <span className={ended ? "run-disc run-disc--done" : "spinner-disc run-disc"} aria-hidden />}
        <h2 className="run-headline" tabIndex={-1} ref={headingRef}>
          {headline}
        </h2>
        {onStop && (
          // outlined, not the Save look: the one filled cream button on a
          // screen is its primary action, and stopping isn't
          <button type="button" className="btn-share run-stop" aria-label="Stop making this mixtape" onClick={onStop}>
            <span className="run-stop-glyph" aria-hidden />
            Stop
          </button>
        )}
      </div>
      <p className={"run-counts" + (live ? " run-counts--live" : "")}>{live ?? counts}</p>
    </div>
  );
}
