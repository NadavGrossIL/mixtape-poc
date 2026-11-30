import { type ReactNode, useEffect, useRef, useState } from "react";
import StudioChatter, { type ChatterPool } from "./StudioChatter";
import LogLine from "./LogLine";
import RunPanel from "./RunPanel";
import Notice from "./Notice";
import {
  CARD_SLOTS,
  type GenerationHalted,
  type RunTrack,
  type Stage,
  type Submitted,
  type WaitPhase,
  phoneLogLine,
  waitCounts,
  waitHeadline,
  waitPhase,
} from "../generationRun";
import { type Highlight, type RunLog, yieldsOf } from "../runLog";
import { displayTitle } from "../displayTitle";
import { liveLine, lookedUp } from "../plainRun";

// The run, while it goes and when it halts (2026-11-29, design spec §A, §C,
// §D, §H).
//
// On a laptop (≥1120px, loading.css "desk") the wait is the result screen
// already: the card's own sleeve on the left, filling in one row at a time
// as the curator writes each song and Spotify confirms it, and the run panel
// on the right (RunPanel live: the status with STOP on its row, the timeline
// drawn live, every search). The card is not a thing that appears at the end
// of a wait; it is what the visitor watches being made. The sleeve says only
// what the events say: a row is blank until its song is written, and gets
// its mark when it is checked.
//
// A run that stops or fails after doing work HALTS here instead of dropping
// back to home (a design panel: "never throw away the agent's work"): the
// sleeve stays as it ended (STOPPED on the spine, unwritten rows dimmed, no
// unshown ✓ claimed), and the panel shows the Notice, the composer (App's
// one instance, moved in) with TRY AGAIN, start over / copy the songs, then
// the frozen trace and every search.
//
// Two voices, kept apart on purpose: the flavour line (StudioChatter) is
// charm and claims nothing — Georgia italic, under the status, never inside a
// list of events; everything else is a backend event.
//
// On a phone there is no room for a status block or a chart: the log keeps
// its lines, its first line gains the counts (no clock since 2026-11-29), every search is
// listed, and the flavour line sits above the log in italic. A jam set has
// no sleeve (taped paper, no spine), so on a laptop its run panel is one
// centred column under the composer, which keeps its own STOP, and its
// written songs stay listed (there is no sleeve to show them).

export interface GeneratingProgressProps {
  stage: Stage;
  logTracks: (RunTrack | undefined)[];
  // what this run sent (useGeneration's `submitted`), printed on the sleeve
  // as the card will print it. Wins over `prompt`.
  submitted?: Submitted | null;
  // the older way in: the composer's text, which can change mid-run
  prompt?: string;
  // the Mixtape · Jam toggle: read only when the run didn't say its own
  // mode (the run's `submitted.mode` wins, so a halted run keeps its skin
  // when the toggle moves — R4)
  jam?: boolean;
  // useGeneration's run, clock origin, reveal and halt
  run: RunLog | null;
  startedAt: number | null;
  finishing: boolean;
  halted: GenerationHalted | null;
  errorTick?: number; // the halted Notice takes focus when it changes
  onStop: () => void;
  // "Start over": gen.dismiss() and the prompt cleared (App's)
  onStartOver: () => void;
  announce: (line: string) => void;
  // halted: the one Composer instance, placed in the panel
  composer?: ReactNode;
  highlight: Highlight;
  onHighlight: (h: Highlight) => void;
  // a guest with daily allowances (isOwner → false)
  limited: boolean;
  // ignored: the run log's searches are read instead (kept so an older
  // caller still type-checks)
  searches?: string[];
  // the run panel's detail, open or closed (App's remembered choice), and
  // whether the owner is looking (its "All runs →")
  hoodOpen?: boolean;
  onHoodOpen?: (open: boolean) => void;
  isOwner?: boolean;
}

// the sleeve's spine and eyebrow, by phase: what is true of the paper now.
// While songs are picked the rows stay blank for a while, so the sleeve says
// why, instead of a "0 OF 8 WRITTEN" that reads as stalled.
const SLEEVE: Record<WaitPhase, { spine: string; eyebrow: string }> = {
  starting: { spine: "PICKING SONGS", eyebrow: "SONGS APPEAR HERE ONCE CHOSEN" },
  seeding: { spine: "READING YOUR PLAYLIST", eyebrow: "SONGS APPEAR HERE ONCE CHOSEN" },
  searching: { spine: "PICKING SONGS", eyebrow: "SONGS APPEAR HERE ONCE CHOSEN" },
  // writing and checking: the spine says it (2026-11-29 deletion pass: the
  // eyebrow said it a second time, the panel's headline a third)
  writing: { spine: "WRITING THE CARD", eyebrow: "" },
  checking: { spine: "CHECKING ON SPOTIFY", eyebrow: "" },
};

const DESK = "(min-width: 1120px)";
const isDesk = () => typeof window !== "undefined" && window.matchMedia(DESK).matches;

export default function GeneratingProgress({
  stage,
  logTracks,
  submitted,
  prompt = "",
  jam: jamToggle = false,
  run,
  startedAt,
  finishing,
  halted,
  errorTick = 0,
  onStop,
  onStartOver,
  announce,
  composer,
  highlight,
  onHighlight,
  limited: _limited,
  hoodOpen = false,
  onHoodOpen,
  isOwner = false,
}: GeneratingProgressProps) {
  const rows = Math.max(CARD_SLOTS, logTracks.length);
  const asked = submitted ?? { prompt: prompt.trim(), seed: null };
  const jam = asked.mode ? asked.mode === "jam" : jamToggle;
  const searchCount = run?.searchCount ?? 0;
  const progress = { stage, logTracks, searchCount, submitted: asked, finishing, run };
  const phase = waitPhase(progress);
  // a jam set is a different card (taped paper, no spine): no sleeve for it
  const sleeve = !jam;
  const written = logTracks.filter(Boolean).length;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [copied, setCopied] = useState(false);
  // mounted inside the home → wait view transition (viewTransition.ts): the
  // move is the entrance, so the sleeve's deal-in and the panel's fade do
  // not play a second time after it (the burst of frames showed a washed
  // sleeve for ~250ms once the box had landed). Read once, at mount.
  const [viaMove] = useState(() => typeof document !== "undefined" && document.documentElement.dataset.vt === "start");

  // Run start on a laptop: focus goes to the status headline (the panel's
  // h2), so the next Tab is STOP. Not for a jam run (its composer, with its
  // STOP, stays where the focus was) and not on a phone. Keyed on the run's
  // clock origin, not on mount: TRY AGAIN on a halted screen starts a new
  // run in this same component, and focus was left on <body> (R3). Once per
  // run (2026-11-29): App no longer remounts this per run — that replayed
  // the sleeve's deal-in on a retry, over a sleeve already on screen.
  useEffect(() => {
    if (halted || !sleeve || !isDesk()) return;
    // the composer that held focus may unmount in this same commit
    const id = requestAnimationFrame(() => headingRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startedAt, halted === null]);

  const pool: ChatterPool = jam && (stage === null || stage === "curating") ? "jamming" : (stage ?? "reading");

  // ── the sleeve ──
  // one word for every halt but a timeout (2026-11-29): the Notice beside
  // it says why, so "STOPPED BY AN ERROR" framed the same event twice
  // FAILED is not STOPPED (panel round 4): a stop is the visitor's, a
  // failure ours; TIMED OUT stays its own word
  const failed = halted && halted.kind !== "stopped";
  const spine = halted ? (failed ? (halted.cause === "deadline" ? "TIMED OUT" : "FAILED") : "STOPPED") : SLEEVE[phase].spine;
  const eyebrow = halted ? `${written} OF ${rows} WRITTEN · NOT SAVED` : SLEEVE[phase].eyebrow;
  // rows a search on the chart produced (once `done` names them)
  const traced =
    highlight?.kind === "search" && run && highlight.take === run.take ? yieldsOf(run, highlight.id) : [];
  const pointedRow = highlight?.kind === "track" && highlight.key.startsWith("#") ? Number(highlight.key.slice(1)) : -1;

  const sleeveEl = sleeve && (
    /* aria-hidden: the live region narrates the milestones, and every fact
       here is also in the run panel beside it */
    <div className={"card sleeve" + (halted ? " sleeve--halted" : "") + (failed ? " sleeve--failed" : "")} aria-hidden>
      <div className="spine">
        <span className="spine-text">{spine}</span>
      </div>
      <div className="card-body">
        <div className="eyebrow">
          <span>
            <span className="fact">SIDE A</span>
            {eyebrow && (
              <>
                {" · "}
                <span className="fact">{eyebrow}</span>
              </>
            )}
          </span>
        </div>
        {/* the curator names the card last, so there is none yet */}
        <div className="card-title sleeve-title">no title yet</div>
        {(asked.prompt || asked.seed) && (
          // as MixtapeCard's prompt line prints it; the one place the
          // prompt is shown during the wait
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
            const cls =
              "sleeve-row" +
              (t ? " sleeve-row--in" : "") +
              (traced.includes(i) || pointedRow === i ? " is-traced" : "");
            return (
              <li
                key={i}
                className={cls}
                onPointerEnter={t ? () => onHighlight({ kind: "track", key: `#${i}` }) : undefined}
                onPointerLeave={t ? () => onHighlight(null) : undefined}
              >
                <span className="sleeve-num">{String(i + 1).padStart(2, "0")}</span>
                {t ? (
                  // keyed so the line fades in when its song is written
                  <span className="sleeve-song" key="song">
                    {t.artist} — {displayTitle(t.title, t.artist)}
                  </span>
                ) : (
                  <span className="sleeve-blank" />
                )}
                {t && t.resolved === true && <span className="sleeve-mark">✓ on Spotify</span>}
                {t && t.resolved === false && <span className="sleeve-mark sleeve-mark--no">not on Spotify</span>}
                {/* Spotify checks three at a time: "checking" only on the
                    ones its events say are in hand; the rest show nothing
                    ("queued" was builder words, 2026-11-29). Not on a
                    halted sleeve: nothing is being checked any more. */}
                {!halted && t && t.resolved === undefined && stage === "resolving" && t.checking && (
                  <span className="sleeve-mark sleeve-mark--wait">checking</span>
                )}
              </li>
            );
          })}
        </ol>
        {/* the joke line, as a margin note on the paper: decoration, never
            beside the status (panel round 4: it read as agent activity) */}
        {!halted && <StudioChatter pool={pool} variant="margin" />}
      </div>
    </div>
  );

  // ── the phone's log (and a jam run's written songs on a laptop) ──
  const searches = run?.searches ?? [];
  const recent = Math.max(0, searches.length - 3);
  const lineText = phoneLogLine(progress);
  const phoneLog = (
    <div className="run-phone">
      {!halted && <StudioChatter pool={pool} variant="margin" />}
      <div className="progress-log run-log" aria-hidden>
        <div className="log-line run-log-head">
          {/* no clock (2026-11-29, the owner): the line says it is working */}
          {lineText}
        </div>
        {/* every search, oldest first; the older ones quieter */}
        {searches.map((s, i) => (
          <div className={"log-search" + (i < recent ? " log-search--old" : "")} key={s.id}>
            <span className="log-arrow">⌕</span> {s.query}
          </div>
        ))}
        {logTracks.map(
          (t, i) => t && <LogLine key={i} index={i} track={{ ...t, title: displayTitle(t.title, t.artist) }} />
        )}
      </div>
    </div>
  );

  // a jam run on a laptop keeps its written songs listed (no sleeve)
  const jamSongs = jam && written > 0 && (
    <div className="progress-log run-jam-songs" aria-hidden>
      {logTracks.map(
        (t, i) => t && <LogLine key={i} index={i} track={{ ...t, title: displayTitle(t.title, t.artist) }} />
      )}
    </div>
  );

  // ── halted: the Notice, start over, copy the songs ──
  const copySongs = async () => {
    const lines = logTracks.filter(Boolean).map((t) => `${t!.artist} — ${t!.title}`);
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setCopied(true);
      announce(`Copied ${lines.length} ${lines.length === 1 ? "song" : "songs"}.`);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      announce("Couldn't copy — select them by hand.");
    }
  };
  // quiet text controls under the composer (2026-11-30, inspector plan item
  // 11): TRY AGAIN, the composer's own button, is the one primary; these
  // two were boxed buttons the same weight as it
  const actions = halted && (
    <>
      <button type="button" className="btn-quiet run-action" onClick={onStartOver}>
        Start over
      </button>
      {written > 0 && (
        <button type="button" className="btn-quiet run-action" onClick={copySongs}>
          {copied ? "Copied ✓" : `Copy the ${written} ${written === 1 ? "song" : "songs"}`}
        </button>
      )}
    </>
  );
  const notice = halted && <Notice {...halted.notice} focusKey={errorTick} className="run-notice" />;

  const status = {
    headline: waitHeadline(progress),
    counts: waitCounts(progress),
    chatter: pool,
  };
  // level 1's words (plainRun.ts): the line under the headline, the queries
  const plainLine = liveLine(progress);
  const queries = lookedUp(run);

  const panel = run && (
    <RunPanel
      mode={halted ? "halted" : "live"}
      runs={[run]}
      shownTake={run.take}
      status={halted ? undefined : status}
      onStop={sleeve ? onStop : undefined}
      // the run is over once `done` arrives: STOP goes (S1)
      stopDisabled={finishing}
      startedAt={startedAt ?? undefined}
      highlight={highlight}
      onHighlight={onHighlight}
      trackLabel={() => null}
      notice={notice}
      composer={composer}
      actions={actions}
      headingRef={headingRef}
      disc={sleeve}
      hoodOpen={hoodOpen}
      onHoodOpen={onHoodOpen}
      liveLine={plainLine}
      lookedUp={queries}
      isOwner={isOwner}
    />
  );

  return (
    <div
      className={
        "loading" +
        (sleeve ? " loading--sleeve" : " loading--jam") +
        (halted ? " loading--halted" : "") +
        (viaMove ? " loading--moved" : "")
      }
    >
      {sleeveEl}
      <div className="loading-desk">
        {/* the phone: the old disc, the log; and when halted, the Notice,
            the composer and the actions over it (the panel's desk parts are
            hidden there) */}
        {!halted && <div className="spinner-disc phone-disc" aria-hidden />}
        {panel}
        {phoneLog}
        {jamSongs}
      </div>
    </div>
  );
}
