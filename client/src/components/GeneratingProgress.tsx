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

//
// On a laptop (loading.css, "desk") the screen is the result screen already:
// the card's own sleeve on the left, filling in one row at a time as the
// curator writes each song and Spotify confirms it, and this log beside it.
// The card is not a thing that appears at the end of a wait; it is what the
// visitor watches being made (2026-11-29). The sleeve says only what the
// events say: a row is blank until its song is written, and gets its tick
// when it is checked. The song lines leave the log there: the sleeve shows
// them, and the same eight lines twice is noise. The log keeps the counts.

// how many queries stay listed; older ones are in the count
const SHOWN_SEARCHES = 4;
// a mixtape is eight songs (curator.ts); the sleeve rules that many rows
const SLOTS = 8;

export default function GeneratingProgress({
  stage,
  logTracks,
  searches,
  prompt = "",
  jam = false,
}: {
  stage: Stage;
  logTracks: (LogTrack | undefined)[];
  // what the curator has looked up on Spotify so far, oldest first
  searches: string[];
  // what was asked for, printed on the sleeve as it is on the card
  prompt?: string;
  // a jam set is being made: its own chatter while the songs are picked
  jam?: boolean;
}) {
  const pool = stage ?? "reading";
  const writing = logTracks.some(Boolean);
  const count = `${searches.length} ${searches.length === 1 ? "search" : "searches"}`;
  const written = logTracks.filter(Boolean).length;
  const checked = logTracks.filter((t) => t && t.resolved !== undefined).length;
  const rows = Math.max(SLOTS, logTracks.length);
  // a jam set is a different card (taped paper, no spine): no sleeve for it
  const sleeve = !jam;
  return (
    <div className={sleeve ? "loading loading--sleeve" : "loading"}>
      {sleeve && (
        /* aria-hidden: the live region narrates the milestones, and every
           fact here is also in the log beside it */
        <div className="card sleeve" aria-hidden>
          <div className="spine">
            <span className="spine-text">NOW PRESSING</span>
          </div>
          <div className="card-body">
            <div className="eyebrow">
              <span>
                <span className="fact">SIDE A</span> ·{" "}
                <span className="fact">
                  {written} OF {rows} WRITTEN
                </span>
                {checked > 0 && (
                  <>
                    {" · "}
                    <span className="fact">
                      {checked} CHECKED ON SPOTIFY
                    </span>
                  </>
                )}
              </span>
            </div>
            <div className="card-title sleeve-title">untitled, so far</div>
            {prompt.trim() && (
              <div className="prompt-line">
                prompted: <em>{prompt.trim()}</em>
              </div>
            )}
            <ol className="sleeve-rows">
              {Array.from({ length: rows }, (_, i) => {
                const t = logTracks[i];
                return (
                  <li key={i} className={t ? "sleeve-row sleeve-row--in" : "sleeve-row"}>
                    <span className="sleeve-num">{String(i + 1).padStart(2, "0")}</span>
                    {t ? (
                      // keyed so the line fades in when its song is written
                      <span className="sleeve-song" key="song">
                        {t.artist} — {t.title}
                      </span>
                    ) : (
                      <span className="sleeve-blank" />
                    )}
                    {t && t.resolved === true && <span className="sleeve-mark">✓ on Spotify</span>}
                    {t && t.resolved === false && (
                      <span className="sleeve-mark sleeve-mark--no">unverified</span>
                    )}
                    {t && t.resolved === undefined && stage === "resolving" && (
                      <span className="sleeve-mark sleeve-mark--wait">checking…</span>
                    )}
                  </li>
                );
              })}
            </ol>
          </div>
        </div>
      )}
      <div className="loading-desk">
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
          {writing && (
            <div className="log-line">
              writing the card
              {/* the counts stand in for the song lines the sleeve shows */}
              {sleeve && (
                <span className="desk-only">
                  {" "}· {written} of {rows}
                  {written === rows && <span className="log-ok"> ok</span>}
                </span>
              )}
            </div>
          )}
          {sleeve && stage === "resolving" && (
            <div className="log-line desk-only">
              checking each song on Spotify · {checked} of {rows}
            </div>
          )}
          {logTracks.map((t, i) => t && <LogLine key={i} index={i} track={t} />)}
        </div>
      )}
      </div>
    </div>
  );
}
