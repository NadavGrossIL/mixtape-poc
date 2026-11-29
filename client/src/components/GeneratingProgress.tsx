import StudioChatter from "./StudioChatter";
import LogLine from "./LogLine";
import { type LogTrack } from "../types";
import { type Stage } from "../generationRun";

// The waiting screen while a mixtape is made: the disc with its caption, then
// the log of what the curator has really done.
//
// Two voices, kept apart on purpose (2026-11-29). The caption under the disc
// is the studio chatter: charm, keyed to the stage, and it claims nothing.
// The log under it holds only facts, each one a backend event: the Spotify
// searches the curator asks for, then each song as it is written and checked.
// They used to share one column, so "checking the bpm…" read as a step, and
// for the first ~25 seconds of a run the chatter was the only line there was:
// the searches happened and nobody was shown them.
//
// There is no separate status line: a fixed "step 1 of 2 · picking the songs"
// sat stacked on the chatter saying the same thing (removed 2026-11-22). The
// search lines are not that: they are new information, not the stage again.

// how many queries stay listed; older ones are in the count
const SHOWN_SEARCHES = 4;

export default function GeneratingProgress({
  stage,
  logTracks,
  searches,
  jam = false,
}: {
  stage: Stage;
  logTracks: (LogTrack | undefined)[];
  // what the curator has looked up on Spotify so far, oldest first
  searches: string[];
  // a jam set is being made: its own chatter while the songs are picked
  jam?: boolean;
}) {
  const pool = stage ?? "reading";
  const writing = logTracks.some(Boolean);
  const count = `${searches.length} ${searches.length === 1 ? "search" : "searches"}`;
  return (
    <div className="loading">
      <div className="spinner-disc" aria-hidden />
      {/* aria-hidden, both: the live region narrates the milestones */}
      <div className="loading-caption" aria-hidden>
        <StudioChatter
          pool={jam && (pool === "reading" || pool === "curating") ? "jamming" : pool}
          inline
        />
        <div className="loading-eta">usually under a minute</div>
      </div>
      {(searches.length > 0 || writing) && (
        <div className="progress-log" aria-hidden>
          {searches.length > 0 &&
            (writing ? (
              // the songs are landing: the searches fold into one line
              <div className="log-line">
                looked songs up on Spotify · {count}
                <span className="log-ok"> ok</span>
              </div>
            ) : (
              <>
                <div className="log-line">looking songs up on Spotify · {count}</div>
                {searches.slice(-SHOWN_SEARCHES).map((q, i) => (
                  // keyed by its place in the whole list, so a line that
                  // scrolls up keeps its node and only the new one fades in
                  <div
                    className="log-search"
                    key={Math.max(0, searches.length - SHOWN_SEARCHES) + i}
                  >
                    <span className="log-arrow">⌕</span> {q}
                  </div>
                ))}
              </>
            ))}
          {writing && <div className="log-line">writing the card</div>}
          {logTracks.map((t, i) => t && <LogLine key={i} index={i} track={t} />)}
        </div>
      )}
    </div>
  );
}
