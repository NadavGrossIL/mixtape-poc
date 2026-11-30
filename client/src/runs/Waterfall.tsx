import { useRef, useState } from "react";
import type { BookRun } from "../types.ts";
import {
  AXIS_MS,
  AXIS_TICKS,
  STATUS_LABEL,
  clock,
  elapsedOf,
  fmtSec,
  fmtUsd,
  partsOf,
  plural,
  resultWordsOf,
  runCost,
  rowSummary,
  tickLabel,
  xOf,
  RECENT_FULL,
  type SortKey,
  type StatusFilter,
} from "../runsData.ts";

// The centrepiece: the newest runs as rows on ONE clock — seconds since each
// run started, fixed 0–60 s — each row a miniature of the run's trace.
//   upper band   the model calls, ink; the open one (running) is lighter and
//                reaches to now
//   lower band   each Spotify search, terracotta; a cached one is an outline
//                (answered from the server's cache, no quota)
//   upper band, after the last call   the check on Spotify, hatched
// Status is never colour alone: a glyph and a word in the row, a ✕ or ■ where
// the run ended. A run past 60 s is clipped at the edge with a ▸ and its true
// duration in the duration column.

const FILTERS: { id: StatusFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "running", label: "Running" },
  { id: "done", label: "Card" },
  { id: "failed", label: "Failed" },
  { id: "stopped", label: "Stopped" },
];

const pct = (x: number) => `${(x * 100).toFixed(3)}%`;

function Marks({ r, now }: { r: BookRun; now: number }) {
  const total = elapsedOf(r, now);
  const live = r.status === "running";
  const sinceStart = now - r.startedAt;
  const end = xOf(total);
  return (
    <>
      {r.calls.map((c) => {
        const open = c.ms === undefined;
        const ms = open ? (live ? Math.max(0, sinceStart - c.at) : Math.max(0, total - c.at)) : c.ms!;
        return (
          <span
            key={`c${c.n}`}
            className="rw-call"
            data-open={(open && live) || undefined}
            // cut off when the visitor left
            data-cut={(open && r.status === "stopped") || undefined}
            // threw, or never answered before the run failed
            data-failed={c.failed || (open && !live && r.status !== "stopped") || undefined}
            style={{ left: pct(xOf(c.at)), width: pct(Math.max(0, xOf(c.at + ms) - xOf(c.at))) }}
          />
        );
      })}
      {r.searches.map((s) => (
        <span
          key={`s${s.id}`}
          className="rw-search"
          data-cached={s.cached || undefined}
          data-refused={s.outcome && s.outcome !== "results" ? true : undefined}
          style={{ left: pct(xOf(s.at)), width: pct(Math.max(0, xOf(s.at + (s.ms ?? (live ? sinceStart - s.at : 0))) - xOf(s.at))) }}
        />
      ))}
      {r.checkAt !== undefined ? (
        <span
          className="rw-check"
          style={{
            left: pct(xOf(r.checkAt)),
            width: pct(Math.max(0, xOf(r.checkAt + (r.checkMs ?? Math.max(0, sinceStart - r.checkAt))) - xOf(r.checkAt))),
          }}
        />
      ) : null}
      {live ? <span className="rw-now" style={{ left: pct(end) }} /> : null}
      {(r.status === "failed" || r.status === "interrupted") && total <= AXIS_MS ? (
        <span className="rw-end rw-end-fail" style={{ left: pct(end) }} aria-hidden="true">
          ✕
        </span>
      ) : null}
      {r.status === "stopped" && total <= AXIS_MS ? (
        <span className="rw-end rw-end-stop" style={{ left: pct(end) }} aria-hidden="true">
          ■
        </span>
      ) : null}
      {total > AXIS_MS ? (
        <span className="rw-over" aria-hidden="true">
          ▸
        </span>
      ) : null}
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
        {r.code ? ` (${r.code})` : ""} · {fmtSec(elapsedOf(r, now))}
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

      {/* one line, the marks most rows carry (edit pass, 2026-11-30: the key
          had eleven items); the rest live in the disclosure below */}
      <ul className="rw-legend" aria-label="Key">
        <li title="A model call: the agent thinking">
          <span className="rw-key rw-key-call" /> Thinking
        </li>
        <li title="A Spotify search, live">
          <span className="rw-key rw-key-search" /> Search
        </li>
        <li title="A search answered from the cache, Spotify not asked again">
          <span className="rw-key rw-key-cached" /> Cached search
        </li>
        <li title="The final check that every song is on Spotify">
          <span className="rw-key rw-key-check" /> Check
        </li>
        <li title="Where a failed run ended">
          <span className="rw-glyph" data-status="failed" /> Failed
        </li>
        <li title="Where the visitor stopped the run">
          <span className="rw-glyph" data-status="stopped" /> Stopped
        </li>
      </ul>
      {/* everything else, behind one closed disclosure (panel round 5) */}
      <details className="rw-gloss-box">
        <summary>What do these mean?</summary>
        <ul className="rw-legend rw-legend-more">
          <li>
            <span className="rw-key rw-key-open" /> a thinking call in flight, or cut off by a stop
          </li>
          <li>
            <span className="rw-key rw-key-failed" /> a thinking call that failed
          </li>
          <li>
            <span className="rw-glyph" data-status="running" /> running
          </li>
          <li>
            <span className="rw-glyph" data-status="done" /> returned a card
          </li>
          <li>▸ ran past 60 s, true time in Took</li>
        </ul>
        <p className="rw-gloss">
          <strong>8/8 ✓</strong> Spotify found every song · <strong>5/8 ◐</strong> found only some ·{" "}
          <strong>1/1 new</strong> a refine’s new songs · <strong>round 2</strong> the agent’s 2nd thinking round, still
          running · <strong>visitor left</strong> stopped before a card. A failure says its cause in words; hover it for the
          code.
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
              {t === 0 ? " s" : ""}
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
