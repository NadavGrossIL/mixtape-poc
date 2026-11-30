import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { type Highlight, type RunLog, liveNow } from "../runLog";
import { type Step, type StepQuery, notesLine, runSteps, songCredits, visitorSteps } from "../runSteps";

// "How it was made", open (2026-11-29): the run as liner notes — one row per
// thing the curator did that a checker would read, in order, each a plain
// sentence. Since 2026-11-30 (inspector plan item 4) no times, no bars and no
// totals: those are operator detail, kept on the owner's /runs page; the
// sheet's head line ("Made in 30s from 8 Spotify searches.") is the one
// total. runSteps.ts makes every word and picks the rows (visitorSteps); this
// only draws them. Under the list, one sentence on how far the notes are
// checked (notesLine).
//
// The hero is the linked hover: a query lights the card rows it led to (App's
// highlight → the card's .is-traced, a 120ms ink) and the other queries dim;
// a card row lights its query and the step that wrote it. Hover or keyboard
// focus, the same. The list's pointer-leave clears it — not each row's — so
// moving between two adjacent queries never passes through "nothing lit".
//
// Motion (none under prefers-reduced-motion, run-panel.css): live, a new row
// slides in once and the one running row's number breathes — the one moving
// thing in the list (the design brief, 2026-11-29: one loop per state; no
// shimmer, no stagger on open, no chip pop).

export interface StepListProps {
  log: RunLog;
  startedAt: number | null; // performance.now() origin (live)
  highlight: Highlight;
  onHighlight: (h: Highlight) => void;
  position: (index: number) => string; // the card number a write index sits at now
  linked?: { searchIds: number[]; writeIndex: number | null };
  // `done` arrived while the sleeve still paces its marks (runSteps `paced`)
  paced?: boolean;
  // live: what is happening now, in the wait's words — the running row in a
  // gap between two steps (visitorSteps)
  nowLine?: string | null;
}

const SHOWN = 6; // a step lists every query up to this many, else 5 and "and N more"

export default function StepList({
  log,
  startedAt,
  highlight,
  onHighlight,
  position,
  linked,
  paced = false,
  nowLine = null,
}: StepListProps) {
  const running = log.status === "running";
  // no clock ticks here any more (no times shown): the list changes when the
  // log does, and `now` only places a running row on the run's timeline
  const now = running && startedAt !== null ? liveNow(log, performance.now() - startedAt) : liveNow(log, 0);
  const shown = useMemo(() => visitorSteps(runSteps(log, now, { paced, position }), running ? nowLine : null), [log, now, paced, running, nowLine, position]);
  const [opened, setOpened] = useState<Set<string>>(() => new Set());

  // rows on screen at mount (or when the take changed) don't slide in; rows
  // that arrive while the run goes do, once
  const seen = useRef<{ take: number; keys: Set<string> } | null>(null);
  if (!seen.current || seen.current.take !== log.take) {
    seen.current = { take: log.take, keys: new Set(shown.map((s) => s.key)) };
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
  const anyLit = shown.some((s) => s.queries.some(litQuery));
  const litStep = (s: Step) => linked?.writeIndex !== null && linked?.writeIndex !== undefined && s.writes.includes(linked.writeIndex);

  const rows = shown.filter((s) => s.n !== null);
  const halt = shown.find((s) => s.n === null);
  // not while the sleeve still paces its marks: the card has not landed
  const notes = running || paced ? null : notesLine(log);

  return (
    <div className={"steps" + (running ? " is-live" : "")}>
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
                  </span>
                </div>
                {qs.length > 0 && (
                  <ul className="step-qs">
                    {qs.map((q) => {
                      const { nums } = songCredits(q, position);
                      const lit = litQuery(q);
                      // the second line, in the sheet's italic: what came of
                      // it in words, and who a song is when the query
                      // doesn't name its artist
                      // one line each: what came of it, then one clause per song
                      // (the per-song asides left on 2026-11-30: each song row now says its own source)
                      const notes = [q.pending ? "searching…" : q.note].filter((x): x is string => Boolean(x));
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
      {notes && <p className="steps-notes">{notes}</p>}
    </div>
  );
}
