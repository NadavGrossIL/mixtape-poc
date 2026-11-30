import { useRef, useState } from "react";
import type { BookRun, BookRunStatus } from "../types.ts";
import {
  AXIS_MS,
  AXIS_TICKS,
  LEGEND,
  STATUS_LABEL,
  clock,
  elapsedOf,
  fmtSec,
  fmtUsd,
  legendOf,
  partsOf,
  plural,
  resultWordsOf,
  rowMarks,
  runCost,
  rowSummary,
  tickLabel,
  wordsOfCode,
  RECENT_FULL,
  type SortKey,
  type StatusFilter,
} from "../runsData.ts";

// The centrepiece: the newest runs as rows on ONE clock — seconds since each
// run started, fixed 0–60 s — each row a miniature of the run's trace.
//   upper band   the model calls, ink; each state its own shape (runsData
//                callMarkOf): solid answered, light still going or stopped,
//                hollow errored, dashed never answered
//   lower band   each Spotify search, terracotta; a cached one is an outline,
//                one the server turned down is grey
//   upper band, after the last call   the check on Spotify, dotted terracotta
// One meaning per mark (Stage 3, item 14): no texture is reused, and the key
// lists exactly the marks the rows on screen carry (legendOf). Status is
// never colour alone: a glyph and a word in the row and on its filter chip,
// a ✕ or ■ where the run ended. A run past 60 s ends in an axis-break mark,
// its true duration in Took right beside it (item 15).

const FILTERS: { id: StatusFilter; label: string; glyph: BookRunStatus | null }[] = [
  { id: "all", label: "All", glyph: null },
  { id: "running", label: "Running", glyph: "running" },
  { id: "done", label: "Card", glyph: "done" },
  { id: "failed", label: "Failed", glyph: "failed" },
  { id: "stopped", label: "Stopped", glyph: "stopped" },
];

const pct = (x: number) => `${(Math.max(0, Math.min(1, x)) * 100).toFixed(3)}%`;
const at = (sp: { x0: number; x1: number }) => ({ left: pct(sp.x0), width: pct(sp.x1 - sp.x0) });

function Marks({ r, now }: { r: BookRun; now: number }) {
  const m = rowMarks(r, now);
  return (
    <>
      {m.calls.map((c) => (
        <span key={`c${c.n}`} className="rw-call" data-mark={c.mark} style={at(c)} />
      ))}
      {m.searches.map((s) => (
        <span key={`s${s.id}`} className="rw-search" data-mark={s.mark} style={at(s)} />
      ))}
      {m.check ? <span className="rw-check" style={at(m.check)} /> : null}
      {m.now !== null ? <span className="rw-now" style={{ left: pct(m.now) }} /> : null}
      {m.end ? (
        <span className={`rw-end rw-end-${m.end.glyph === "failed" ? "fail" : "stop"}`} style={{ left: pct(m.end.x) }} aria-hidden="true">
          {m.end.glyph === "failed" ? "✕" : "■"}
        </span>
      ) : null}
      {m.over ? <span className="rw-break" aria-hidden="true" /> : null}
    </>
  );
}

type Price = { inputPerMTok: number; outputPerMTok: number } | null;

function Readout({ r, now, top, price }: { r: BookRun; now: number; top: number; price: Price }) {
  const p = partsOf(r, now);
  const cached = r.searches.filter((s) => s.cached).length;
  const cost = runCost(r, price);
  return (
    <div className="rw-readout" style={{ top }} role="presentation">
      <p className="rw-ro-head">
        <span className="rw-ro-kind">{r.kind === "new" ? "New mixtape" : "Refine"}</span> · {clock(r.startedAt)} ·{" "}
        {STATUS_LABEL[r.status]}
        {r.code ? `: ${wordsOfCode(r.code)}` : ""} · {fmtSec(elapsedOf(r, now))}
        {r.status === "running" ? " so far" : ""}
      </p>
      <p className="rw-ro-prompt">“{r.prompt}”</p>
      <dl className="rw-ro-grid">
        <dt>Thinking</dt>
        <dd>
          {fmtSec(p.modelMs)} · {plural(r.calls.length, "round")}
        </dd>
        <dt>Searches</dt>
        <dd>
          {fmtSec(p.searchMs)} · {r.searchCount} asked, {cached} cached
        </dd>
        <dt>Check</dt>
        <dd>{r.checked ? `${fmtSec(p.checkMs)} · ${r.verified} of ${r.checked} found` : "not reached"}</dd>
        {cost !== null ? (
          <>
            <dt>Cost</dt>
            <dd>{fmtUsd(cost)} est.</dd>
          </>
        ) : null}
      </dl>
      <p className="rw-ro-hint">Enter or click for the whole run</p>
    </div>
  );
}

export default function Waterfall({
  rows,
  matching,
  counts,
  status,
  onStatus,
  sort,
  onSort,
  now,
  selected,
  onSelect,
  price,
}: {
  rows: BookRun[];
  matching: number;
  counts: Record<StatusFilter, number>;
  status: StatusFilter;
  onStatus: (s: StatusFilter) => void;
  sort: SortKey;
  onSort: (s: SortKey) => void;
  now: number;
  selected: string | null;
  onSelect: (id: string) => void;
  price: Price;
}) {
  const [hover, setHover] = useState<{ id: string; top: number } | null>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const hovered = hover ? rows.find((r) => r.id === hover.id) : null;
  const legend = legendOf(rows, now);

  function show(el: HTMLElement, id: string) {
    const list = listRef.current;
    if (!list) return;
    const row = el.getBoundingClientRect();
    const box = list.getBoundingClientRect();
    setHover({ id, top: row.bottom - box.top + 6 });
  }

  function onKey(e: React.KeyboardEvent<HTMLButtonElement>, i: number) {
    const go = (j: number) => {
      const btns = listRef.current?.querySelectorAll<HTMLButtonElement>(".rw-row");
      btns?.[Math.max(0, Math.min(rows.length - 1, j))]?.focus();
    };
    if (e.key === "ArrowDown") (e.preventDefault(), go(i + 1));
    else if (e.key === "ArrowUp") (e.preventDefault(), go(i - 1));
    else if (e.key === "Home") (e.preventDefault(), go(0));
    else if (e.key === "End") (e.preventDefault(), go(rows.length - 1));
    else if (e.key === "Escape") setHover(null);
  }

  return (
    <section className="rd-sheet rw" aria-labelledby="rw-title">
      <div className="rd-panel-head">
        <div>
          <h2 className="rd-panel-title" id="rw-title">
            The fleet
          </h2>
          <p className="rd-panel-sub">
            {rows.length < counts[status]
              ? `The ${sort === "slowest" ? "slowest" : "newest"} ${rows.length} of ${counts[status]} runs`
              : `${plural(rows.length, "run")}`}
            , each drawn on the same clock: seconds since it started.
            {matching < counts[status] ? ` Only the newest ${RECENT_FULL} kept runs are held in full for drawing.` : ""}
          </p>
        </div>
        <div className="rw-tools">
          <div className="rd-chips" role="radiogroup" aria-label="Show runs that">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                role="radio"
                aria-checked={status === f.id}
                className="rd-chip"
                onClick={() => onStatus(f.id)}
                disabled={f.id !== "all" && counts[f.id] === 0}
              >
                {f.glyph ? <span className="rw-glyph" data-status={f.glyph} aria-hidden="true" /> : null}
                {f.label} <span className="rd-chip-n">{counts[f.id]}</span>
              </button>
            ))}
          </div>
          <label className="rd-sort">
            <span>Order</span>
            <select value={sort} onChange={(e) => onSort(e.target.value as SortKey)}>
              <option value="newest">Newest first</option>
              <option value="slowest">Slowest first</option>
            </select>
          </label>
        </div>
      </div>

      {/* exactly the marks the rows below carry, one inline row (Stage 3,
          item 14); the status glyphs are keyed on the filter chips above */}
      {legend.length ? (
        <ul className="rw-legend" aria-label="Key to the marks">
          {legend.map((k, i) => {
            const g = LEGEND[k].group;
            // the first mark of a lane, or a mark that is its own entry
            const first = g === null || i === 0 || LEGEND[legend[i - 1]!].group !== g;
            return (
              <li key={k} title={LEGEND[k].title} data-group-start={first || undefined}>
                <span className="rw-key" data-key={k} aria-hidden="true" />
                <span>{g && LEGEND[k].label !== g ? <span className="vh">{g}, </span> : null}{LEGEND[k].label}</span>
              </li>
            );
          })}
        </ul>
      ) : null}
      <details className="rw-gloss-box">
        <summary>How to read the Result column</summary>
        <p className="rw-gloss">
          <strong>8/8 ✓</strong> Spotify found every song · <strong>5/8 ◐</strong> found only some ·{" "}
          <strong>1/1 new</strong> a refine’s new songs · <strong>round 2</strong> the agent’s 2nd thinking round, still
          running · <strong>visitor left</strong> stopped before a card. A failure says its cause in words; hover it for
          the full sentence.
        </p>
      </details>

      <div className="rw-grid rw-axis" aria-hidden="true">
        <span className="rw-col-head">Kind</span>
        <span className="rw-col-head">Start</span>
        <span className="rw-col-head">Prompt</span>
        <span className="rw-ticks">
          {AXIS_TICKS.map((t) => (
            <span key={t} className="rw-tick" style={{ left: pct(t / AXIS_MS) }}>
              {tickLabel(t)}
              {t === AXIS_MS ? " s" : ""}
            </span>
          ))}
        </span>
        <span className="rw-col-head rw-num">Took</span>
        <span className="rw-col-head">Result</span>
      </div>

      {rows.length === 0 ? (
        <p className="rw-none">No runs match. Pick another filter or a wider window.</p>
      ) : (
        <ol className="rw-rows" ref={listRef} onMouseLeave={() => setHover(null)} aria-label="Runs, newest first">
          {rows.map((r, i) => (
            <li key={r.id}>
              <button
                type="button"
                className="rw-row rw-grid"
                data-status={r.status}
                aria-pressed={selected === r.id}
                aria-label={rowSummary(r, now)}
                onClick={() => onSelect(r.id)}
                onMouseEnter={(e) => show(e.currentTarget, r.id)}
                onFocus={(e) => show(e.currentTarget, r.id)}
                onBlur={() => setHover(null)}
                onKeyDown={(e) => onKey(e, i)}
              >
                <span className="rw-kind">
                  <span className="rw-glyph" data-status={r.status} aria-hidden="true" />
                  {r.kind === "new" ? "New" : "Refine"}
                </span>
                <span className="rw-start">{clock(r.startedAt)}</span>
                {/* its own column, never over the bars (panel round 4) */}
                <span className="rw-prompt-col" aria-hidden="true" title={r.prompt}>
                  {r.prompt}
                </span>
                <span className="rw-plot">
                  <Marks r={r} now={now} />
                </span>
                <span className="rw-took rw-num" data-over={elapsedOf(r, now) > AXIS_MS || undefined}>
                  {fmtSec(elapsedOf(r, now))}
                </span>
                {(() => {
                  const w = resultWordsOf(r);
                  return (
                    <span className="rw-result" data-status={r.status} title={w.title}>
                      {w.text}
                    </span>
                  );
                })()}
              </button>
            </li>
          ))}
        </ol>
      )}
      {hovered && hover ? <Readout r={hovered} now={now} price={price} top={hover.top + (listRef.current?.offsetTop ?? 0)} /> : null}
    </section>
  );
}
