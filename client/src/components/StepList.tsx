import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { type Highlight, type RunLog, liveNow } from "../runLog";
import { type Step, type StepQuery, runSteps, songCredits, stepDuration, stepTotals } from "../runSteps";

// "How it was made", open (2026-11-29): the run as liner notes — one row per
// thing the curator did, in order, each a plain sentence with its real
// duration on the right and a bar on one shared time axis under it. The
// sentence is the label, so there is no legend: the two bar tones (thinking,
// Spotify) are named once, in the footer's totals. runSteps.ts makes every
// word; this only draws them.
//
// The hero is the linked hover: a query lights the card rows it led to (App's
// highlight → the card's .is-traced, a 120ms ink) and the other queries dim;
// a card row lights its query and the step that wrote it. Hover or keyboard
// focus, the same. The list's pointer-leave clears it — not each row's — so
// moving between two adjacent queries never passes through "nothing lit".
//
// Motion (none under prefers-reduced-motion, run-panel.css): live, a new row
// slides in once and the running row's bar grows with the one clock — the
// one moving thing while the list is open (the design brief, 2026-11-29: one
// loop per state; no shimmer, no stagger on open, no chip pop).

export interface StepListProps {
  log: RunLog;
  startedAt: number | null; // performance.now() origin (live)
  highlight: Highlight;
  onHighlight: (h: Highlight) => void;
  position: (index: number) => string; // the card number a write index sits at now
  linked?: { searchIds: number[]; writeIndex: number | null };
  // `done` arrived while the sleeve still paces its marks (runSteps `paced`)
  paced?: boolean;
}

const SHOWN = 6; // a step lists every query up to this many, else 5 and "and N more"
const reduced = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function useTick(running: boolean): number {
  const [t, setT] = useState(() => performance.now());
  useEffect(() => {
    if (!running) return;
    setT(performance.now());
    const id = window.setInterval(() => setT(performance.now()), reduced() ? 1000 : 250);
    return () => window.clearInterval(id);
  }, [running]);
  return t;
}

export default function StepList({
  log,
  startedAt,
  highlight,
  onHighlight,
  position,
  linked,
  paced = false,
}: StepListProps) {
  const running = log.status === "running";
  const tick = useTick(running && startedAt !== null);
  // the run's one clock: the bars and the running row both read it
  const now = running && startedAt !== null ? liveNow(log, tick - startedAt) : liveNow(log, 0);
  const list = useMemo(() => runSteps(log, now, { paced }), [log, now, paced]);
  const totals = stepTotals(list);
  const [opened, setOpened] = useState<Set<string>>(() => new Set());

  // rows on screen at mount (or when the take changed) don't slide in; rows
  // that arrive while the run goes do, once
  const seen = useRef<{ take: number; keys: Set<string> } | null>(null);
  if (!seen.current || seen.current.take !== log.take) {
    seen.current = { take: log.take, keys: new Set(list.steps.map((s) => s.key)) };
  }
  const isNew = (s: Step) => running && !seen.current!.keys.has(s.key);

  // a highlight this list set is cleared when it goes (the region closed with
  // a query focused would leave the card's rows lit)
  const setByUs = useRef(false);
  // flushSync: the card's rows light in the next frame, not the one after
  // (a pointer enter is a continuous event React would defer)
  const lightQuery = (id: number) => {
    if (highlight?.kind === "search" && highlight.take === log.take && highlight.id === id) return;
    setByUs.current = true;
    flushSync(() => onHighlight({ kind: "search", take: log.take, id }));
  };
  const clear = () => {
    if (!setByUs.current) return;
    setByUs.current = false;
    onHighlight(null);
  };
  const clearRef = useRef(clear);
  clearRef.current = clear;
  useEffect(() => () => clearRef.current(), []);

  const litQuery = (q: StepQuery) =>
    (highlight?.kind === "search" && highlight.take === log.take && highlight.id === q.id) ||
    (linked?.searchIds.includes(q.id) ?? false);
  const anyLit = list.steps.some((s) => s.queries.some(litQuery));
  const litStep = (s: Step) => linked?.writeIndex !== null && linked?.writeIndex !== undefined && s.writes.includes(linked.writeIndex);

  const pct = (ms: number) => `${Math.min(100, (Math.max(0, ms) / list.domain) * 100)}%`;
  const rows = list.steps.filter((s) => s.n !== null);
  // the Spotify total shows whenever a step drew a Spotify bar, so the
  // totals cover every bar (a refine that only checked included)
  const spotifyRow = Boolean(totals.spotify) || rows.some((s) => s.tone === "spotify");
  const halt = list.steps.find((s) => s.n === null);

  return (
    <div className={"steps" + (running ? " is-live" : "")}>
      {/* not while it runs (panel round 4): the counter is the one live
          clock, and running sums beside it could only disagree with it */}
      {!running && rows.length > 0 && (totals.thinking || spotifyRow) && (
        // the two tones, named once, as a two-row table at the TOP (2026-11-30,
        // the coordinator's call on item 10): the key to the two bar styles
        // before the reader meets a bar, and in view at 1440x900. No "in all"
        // row: the head already says "Made in 25s".
        <dl className="steps-foot steps-key">
          {totals.thinking && (
            <div className="steps-tot">
              <dt>
                <span className="steps-swatch steps-swatch--think" aria-hidden />
                Thinking
              </dt>
              <dd className="steps-num">{totals.thinking}</dd>
            </div>
          )}
          {spotifyRow && (
            <div className="steps-tot">
              <dt>
                <span className="steps-swatch steps-swatch--spotify" aria-hidden />
                Waiting on Spotify
              </dt>
              <dd className="steps-num">{totals.spotify || "<0.1s"}</dd>
            </div>
          )}
        </dl>
      )}
      {rows.length === 0 ? (
        <p className="steps-none">{running ? "Nothing yet: each step shows here as it starts" : "Nothing was recorded for this take."}</p>
      ) : (
        <ol
          className={"steps-list" + (anyLit ? " has-lit" : "")}
          onPointerLeave={clear}
        >
          {rows.map((s) => {
            const open = opened.has(s.key);
            const qs = s.queries.length > SHOWN && !open ? s.queries.slice(0, SHOWN - 1) : s.queries;
            const more = s.queries.length - qs.length;
            return (
              <li
                key={`${log.take}:${s.key}`}
                className={
                  "step" +
                  (s.tone === "think" ? " step--think" : " step--spotify") +
                  (s.running ? " is-running" : "") +
                  (isNew(s) ? " is-new" : "") +
                  (litStep(s) ? " is-lit" : "")
                }
              >
                {/* pointing at a step's own line, past its queries, lets go */}
                <div className="step-line" onPointerEnter={clear}>
                  <span className="step-n" aria-hidden>
                    {s.n}
                  </span>
                  <span className="step-text">
                    {s.sentence}
                    {s.note && <span className="step-q-note step-note">{s.note}</span>}
                    {s.reused && <ReusedChip />}
                  </span>
                  {/* every step that draws a bar has a time (panel round 5): an
                      instant answer from the cache reads "<0.1s", not nothing */}
                  <span className="step-ms">{s.running ? stepDuration(Math.max(s.ms, 1)) : stepDuration(s.ms) || "<0.1s"}</span>
                </div>
                <div className="step-track" aria-hidden>
                  <span className="step-bar" // at least 14px so a short Spotify step is a bar, not a fleck (panel
                    // round 4), pulled left so it never runs past the lane
                    style={{ left: `min(${pct(s.start)}, calc(100% - 14px))`, width: `max(14px, ${pct(s.ms)})` }} />
                </div>
                {qs.length > 0 && (
                  <ul className="step-qs">
                    {qs.map((q) => {
                      const { nums, asides } = songCredits(q, position);
                      const lit = litQuery(q);
                      // the second line, in the sheet's italic: what came of
                      // it in words, and who a song is when the query
                      // doesn't name its artist
                      // one line each: what came of it, then one clause per song
                      const notes = [q.pending ? "searching…" : q.note, ...asides].filter((x): x is string => Boolean(x));
                      return (
                        <li
                          key={q.id}
                          className={"step-q" + (lit ? " is-lit" : "") + (q.pending ? " is-pending" : "")}
                          tabIndex={0}
                          data-search-id={q.id}
                          onPointerEnter={() => lightQuery(q.id)}
                          onFocus={() => lightQuery(q.id)}
                          onBlur={(e) => {
                            // to another query: its focus sets the new one
                            if (!(e.relatedTarget as HTMLElement | null)?.classList?.contains("step-q")) clear();
                          }}
                        >
                          {/* no quote marks: the step above says these are searches */}
                          <span className="step-q-main">
                            <span className="step-q-text">{q.query}</span>
                            {notes.map((n, k) => (
                              <span key={k} className="step-q-note">
                                {n}
                              </span>
                            ))}
                          </span>
                          {q.reused && <ReusedChip />}
                          {nums.length > 0 && (
                            // the card's own numerals, as chips: the same
                            // filled "04" lights here and on the card
                            <span className="step-q-songs">
                              <span className="sr-only">{nums.length === 1 ? "led to song" : "led to songs"} </span>
                              {nums.map((n, k) => (
                                // a hovered song fills only its own chip; a hovered
                                // query fills all of them (panel round 4)
                                <span
                                  key={k}
                                  className={
                                    "step-chip" +
                                    (linked?.writeIndex !== null && linked?.writeIndex !== undefined && q.songs[k] !== linked.writeIndex ? " is-other" : "")
                                  }
                                >
                                  {k > 0 && <span className="sr-only">, </span>}
                                  {n}
                                </span>
                              ))}
                            </span>
                          )}
                        </li>
                      );
                    })}
                    {more > 0 && (
                      <li className="step-q-more">
                        <button
                          type="button"
                          className="step-more"
                          onClick={() => setOpened((o) => new Set(o).add(s.key))}
                        >
                          and {more} more
                        </button>
                      </li>
                    )}
                  </ul>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {halt && <p className="step-end">{halt.sentence}</p>}

    </div>
  );
}

// a search Spotify had answered before: one small word, its meaning in the
// title and for a screen reader (panel round 5)
function ReusedChip() {
  return (
    <span className="step-reused" title="Searched before — Spotify's earlier answer was reused">
      reused<span className="sr-only">: searched before, Spotify's earlier answer was reused</span>
    </span>
  );
}
