import { useEffect, useState } from "react";
import StudioChatter from "./StudioChatter";
import LogLine from "./LogLine";
import {
  CARD_SLOTS,
  type RunTrack,
  type Stage,
  type Submitted,
  type WaitPhase,
  waitHeadline,
  waitPhase,
} from "../generationRun";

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
// On a phone there is no separate status line: a fixed "step 1 of 2 · picking
// the songs" sat stacked on the chatter saying the same thing (removed
// 2026-11-22), and the log's own lines say the step there.
//
// On a laptop (loading.css, "desk") the screen is the result screen already:
// the card's own sleeve on the left, filling in one row at a time as the
// curator writes each song and Spotify confirms it, and this log beside it.
// The card is not a thing that appears at the end of a wait; it is what the
// visitor watches being made (2026-11-29). The sleeve says only what the
// events say: a row is blank until its song is written, and gets its tick
// when it is checked. The song lines leave the log there: the sleeve shows
// them, and the same eight lines twice is noise.
//
// The laptop has a headline, though (2026-11-29, after a design panel): one
// line in the card's type, above the chatter, saying the real phase and its
// count (generationRun.ts waitHeadline). With the sleeve beside it the
// screen is wide enough that the jokes read as the status, so the true step
// goes first and the chatter under it, smaller. The log's count lines say
// the same thing, so they leave the log there; it keeps the searches, which
// the headline does not name, and keeps them once songs land: folded to a
// count, the evidence of the work disappeared just as the card began.

// how many queries stay listed; older ones are in the count
const SHOWN_SEARCHES = 4;

// The laptop headline's clock (2026-11-29): seconds since this screen came
// up, which is when the run started (App mounts it with the run). From the
// clock, not a count of ticks, so a throttled background tab still reads
// true when it comes back. A plain counter, nothing animates.
function useElapsed(): string {
  const [since] = useState(() => Date.now());
  const [now, setNow] = useState(since);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const s = Math.max(0, Math.floor((now - since) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// the sleeve's spine and eyebrow, by phase: what is true of the paper now.
// While songs are picked the rows stay blank for a while, so the sleeve says
// why, instead of a "0 OF 8 WRITTEN" that reads as stalled.
const SLEEVE: Record<WaitPhase, { spine: string; eyebrow: string }> = {
  starting: { spine: "PICKING SONGS", eyebrow: "SONGS APPEAR HERE ONCE CHOSEN" },
  seeding: { spine: "READING YOUR PLAYLIST", eyebrow: "SONGS APPEAR HERE ONCE CHOSEN" },
  searching: { spine: "PICKING SONGS", eyebrow: "SONGS APPEAR HERE ONCE CHOSEN" },
  writing: { spine: "WRITING THE CARD", eyebrow: "BEING WRITTEN" },
  checking: { spine: "CHECKING ON SPOTIFY", eyebrow: "BEING CHECKED ON SPOTIFY" },
};

export default function GeneratingProgress({
  stage,
  logTracks,
  searches,
  submitted,
  prompt = "",
  jam = false,
}: {
  stage: Stage;
  logTracks: (RunTrack | undefined)[];
  // what the curator has looked up on Spotify so far, oldest first
  searches: string[];
  // what this run sent (useGeneration's `submitted`), printed on the sleeve
  // as the card will print it. Wins over `prompt`.
  submitted?: Submitted | null;
  // the older way in: the composer's text, which can change mid-run
  prompt?: string;
  // a jam set is being made: its own chatter while the songs are picked
  jam?: boolean;
}) {
  const pool = stage ?? "reading";
  const writing = logTracks.some(Boolean);
  const count = `${searches.length} ${searches.length === 1 ? "search" : "searches"}`;
  const rows = Math.max(CARD_SLOTS, logTracks.length);
  const asked = submitted ?? { prompt: prompt.trim(), seed: null };
  const phase = waitPhase({ stage, logTracks, searches });
  // a jam set is a different card (taped paper, no spine): no sleeve for it
  const sleeve = !jam;
  const elapsed = useElapsed();
  return (
    <div className={sleeve ? "loading loading--sleeve" : "loading"}>
      {sleeve && (
        /* aria-hidden: the live region narrates the milestones, and every
           fact here is also in the headline and log beside it */
        <div className="card sleeve" aria-hidden>
          <div className="spine">
            <span className="spine-text">{SLEEVE[phase].spine}</span>
          </div>
          <div className="card-body">
            <div className="eyebrow">
              <span>
                <span className="fact">SIDE A</span> ·{" "}
                <span className="fact">{SLEEVE[phase].eyebrow}</span>
              </span>
            </div>
            {/* the curator names the card last, so there is none yet */}
            <div className="card-title sleeve-title">no title yet</div>
            {(asked.prompt || asked.seed) && (
              // as MixtapeCard's prompt line prints it
              <div className="prompt-line">
                {asked.prompt && (
                  <>
                    prompted: <em>{asked.prompt}</em>
                  </>
                )}
                {asked.prompt && asked.seed && " · "}
                {asked.seed && (
                  <>
                    in the spirit of: <em>{asked.seed}</em>
                  </>
                )}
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
                    {/* Spotify checks three at a time: "checking…" only on
                        the ones its events say are in hand, the rest wait */}
                    {t && t.resolved === undefined && stage === "resolving" && (
                      <span className="sleeve-mark sleeve-mark--wait" key={t.checking ? "on" : "q"}>
                        {t.checking ? "checking…" : "queued"}
                      </span>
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
      {/* aria-hidden, all: the live region narrates the milestones */}
      <div className="loading-caption" aria-hidden>
        {sleeve && (
          <div className="loading-headline desk-only">
            {waitHeadline({ stage, logTracks, searches, submitted: asked })}
            <span className="loading-clock"> · {elapsed}</span>
          </div>
        )}
        <StudioChatter
          pool={jam && (pool === "reading" || pool === "curating") ? "jamming" : pool}
          inline
        />
        <div className="loading-eta">usually under a minute</div>
      </div>
      {(searches.length > 0 || writing) && (
        <div
          className={
            // on a laptop, a log with no searches yet has nothing the
            // headline doesn't say: no empty ruled box
            searches.length ? "progress-log" : "progress-log progress-log--counts"
          }
          aria-hidden
        >
          {searches.length > 0 &&
            (writing ? (
              <>
                {/* the songs are landing: the searches fold into one line,
                    and on a laptop the last few stay listed under it */}
                <div className="log-line">
                  looked songs up on Spotify · {count}
                  <span className="log-ok"> ok</span>
                </div>
                {sleeve &&
                  searches.slice(-SHOWN_SEARCHES).map((q, i) => (
                    <div
                      className="log-search desk-only"
                      key={Math.max(0, searches.length - SHOWN_SEARCHES) + i}
                    >
                      <span className="log-arrow">⌕</span> {q}
                    </div>
                  ))}
              </>
            ) : (
              <>
                {/* the laptop's headline says this line */}
                <div className="log-line phone-only">looking songs up on Spotify · {count}</div>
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
          {/* the laptop's headline says this line, with its count */}
          {writing && <div className="log-line phone-only">writing the card</div>}
          {logTracks.map((t, i) => t && <LogLine key={i} index={i} track={t} />)}
        </div>
      )}
      </div>
    </div>
  );
}
