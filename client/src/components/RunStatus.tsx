import { type RefObject } from "react";

// The run's status block on a laptop: what the curator is doing (the headline,
// the phase only), what is happening now, and STOP on the same row, because the
// control sits on the line whose state it changes.
//
// No clock: the live line already shows it is working.
export default function RunStatus({
  headline,
  live,
  ended,
  onStop,
  headingRef,
  disc = true,
}: {
  headline: string; // "Picking the songs"
  live?: string; // plainRun.ts liveLine
  ended: boolean; // the disc stops spinning
  onStop?: () => void; // omitted once the run is over
  headingRef?: RefObject<HTMLHeadingElement | null>; // focused on run start
  // the disc beside the headline. Off for a jam run: the composer's area
  // already shows the run is on.
  disc?: boolean;
}) {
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
      <p className="run-live-line">{live}</p>
    </div>
  );
}
