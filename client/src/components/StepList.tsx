import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { type Highlight, type RunLog, formatClock, liveNow } from "../runLog";
import { type Step, type StepQuery, runSteps, stepDuration, stepTotals } from "../runSteps";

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
// slides in once and the running row's bar grows with the one clock, its
// shimmer the only moving thing in the list; opened on a finished take, the
// rows stagger in and the bars draw once — never again on a re-render, a
// hover or a take switch (the intro class is latched at mount and dropped).

export interface StepListProps {
  log: RunLog;
  startedAt: number | null; // performance.now() origin (live)
  highlight: Highlight;
  onHighlight: (h: Highlight) => void;
  position: (index: number) => string; // the card number a write index sits at now
  linked?: { searchIds: number[]; writeIndex: number | null };
  // live only: the header with the run's clock ("How it's being made · 0:13")
  header?: boolean;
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

const songsText = (q: StepQuery, position: (i: number) => string) => {
  const nums = q.songs.map(position);
  return { word: nums.length === 1 ? "song" : "songs", nums };
};

export default function StepList({
  log,
  startedAt,
  highlight,
  onHighlight,
  position,
  linked,
  header = false,
  paced = false,
}: StepListProps) {
  const running = log.status === "running";
  const tick = useTick(running && startedAt !== null);
  // the run's one clock: the header, the bars and the running row all read it
  const now = running && startedAt !== null ? liveNow(log, tick - startedAt) : liveNow(log, 0);
  const list = useMemo(() => runSteps(log, now, { paced }), [log, now, paced]);
  const totals = stepTotals(list);
  const [opened, setOpened] = useState<Set<string>>(() => new Set());

  // the open's intro: latched at mount for a finished take, dropped after it
  const [intro, setIntro] = useState(() => !running && !reduced());
  useEffect(() => {
    if (!intro) return;
    const id = window.setTimeout(() => setIntro(false), 520);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // rows on screen at mount (or when the take changed) don't slide in; rows
  // that arrive while the run goes do, once
  const seen = useRef<{ take: number; keys: Set<string> } | null>(null);
  if (!seen.current || seen.current.take !== log.take) {
    seen.current = { take: log.take, keys: new Set(list.steps.map((s) => s.key)) };
  }
  const isNew = (s: Step) => running && !seen.current!.keys.has(s.key);
  // a song chip pops in when the run that it belongs to ends here, not when
  // an old take is shown again
  const watched = useRef<number | null>(null);
  const [popTake, setPopTake] = useState<number | null>(null);
  useEffect(() => {
    if (running) watched.current = log.take;
    else if (watched.current === log.take) {
      watched.current = null;
      setPopTake(log.take);
      const id = window.setTimeout(() => setPopTake(null), 600);
      return () => window.clearTimeout(id);
    }
  }, [running, log.take]);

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
  const halt = list.steps.find((s) => s.n === null);

  return (
    <div className={"steps" + (intro ? " is-intro" : "") + (running ? " is-live" : "")}>
      {header && (
        <p className="steps-head">
          How it’s being made · <span className="steps-num">{formatClock(now)}</span>
        </p>
      )}
      {rows.length === 0 ? (
        <p className="steps-none">{running ? "Getting started…" : "Nothing was recorded for this take."}</p>
      ) : (
        <ol
          className={"steps-list" + (anyLit ? " has-lit" : "")}
          onPointerLeave={clear}
        >
          {rows.map((s, i) => {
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
                style={intro ? ({ "--i": Math.min(i, 6) } as React.CSSProperties) : undefined}
              >
                {/* pointing at a step's own line, past its queries, lets go */}
                <div className="step-line" onPointerEnter={clear}>
                  <span className="step-n" aria-hidden>
                    {s.n}
                  </span>
                  <span className="step-text">{s.sentence}</span>
                  <span className="step-ms">{stepDuration(s.ms)}</span>
                </div>
                <div className="step-track" aria-hidden>
                  <span className="step-bar" style={{ left: pct(s.start), width: `max(2px, ${pct(s.ms)})` }} />
                </div>
                {qs.length > 0 && (
                  <ul className="step-qs">
                    {qs.map((q) => {
                      const { word, nums } = songsText(q, position);
                      const lit = litQuery(q);
                      return (
                        <li
                          key={q.id}
                          className={"step-q" + (lit ? " is-lit" : "") + (q.pending ? " is-pending" : "")}
                          tabIndex={0}
                          onPointerEnter={() => lightQuery(q.id)}
                          onFocus={() => lightQuery(q.id)}
                          onBlur={(e) => {
                            // to another query: its focus sets the new one
                            if (!(e.relatedTarget as HTMLElement | null)?.classList?.contains("step-q")) clear();
                          }}
                        >
                          <span className="step-q-text">“{q.query}”</span>
                          {nums.length > 0 && (
                            <>
                              {" "}
                              <span className={"step-q-songs" + (popTake === log.take ? " is-pop" : "")}>
                                → {word} <span className="steps-num">{nums.join(", ")}</span>
                              </span>
                            </>
                          )}
                          {q.note && <span className="step-q-note"> · {q.note}</span>}
                          {q.pending && <span className="step-q-note"> · searching…</span>}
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
      {rows.length > 0 && (
        <p className="steps-foot">
          <span className="steps-swatch steps-swatch--think" aria-hidden />
          Thinking <span className="steps-num">{totals.thinking}</span>
          {/* live and nothing searched yet: no "Spotify 0 ms" */}
          {(list.spotifyMs > 0 || !running) && (
            <>
              <span className="steps-dot"> · </span>
              <span className="steps-swatch steps-swatch--spotify" aria-hidden />
              Spotify <span className="steps-num">{totals.spotify}</span>
            </>
          )}
          {!running && (
            <>
              <span className="steps-dot"> · </span>
              <span className="steps-num">{totals.total}</span> in all
            </>
          )}
        </p>
      )}
    </div>
  );
}
