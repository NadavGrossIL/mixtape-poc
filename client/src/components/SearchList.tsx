import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Highlight, type LoggedSearch, type RunLog, markStyle, formatAt, yieldText, yieldsOf } from "../runLog";
import { MarkGlyph } from "./RunTrace";

// Every search the curator asked, in the order it asked them (2026-11-29,
// design spec §A.4 / §B). A design panel counted "7 searches" in the headline
// and found four listed, so the trail read as decoration: now the list is all
// of them, a repeat is its own row (it was its own call), and once the run
// finishes each row says what it produced on the card.
//
// Second pass (2026-11-29): a header names the columns, so each figure has
// one stated meaning — the time is when it was ASKED (the readout says the
// same), and the last column is "results → songs": the count Spotify sent
// back stays beside what it led to ("10 → 04 06", "10 → none"; T11). Mid-run
// a search in flight says "searching…" in words, and an answered one shows
// its count; which song came from which search is only known at `done`, and
// nothing is guessed.
//
// Rows are list markup a screen reader reads, but not focusable: they do
// nothing. Hovering one lights its mark on the chart and the card rows it
// produced (App's highlight). The chart is the keyboard path.

export interface SearchListProps {
  log: RunLog;
  mode: "live" | "halted" | "record";
  highlight: Highlight;
  onHighlight: (h: Highlight) => void;
  // the card number a write index sits at now ("05"); the run's own order
  // (index + 1) when omitted
  position?: (index: number) => string;
  // the full "05 Artist — Title" for the hover text, when known
  label?: (index: number) => string | null;
  // searches lit from elsewhere (a card row's provenance, a model call)
  litIds?: number[];
}

// the glyph a row shows: the chart's own mark for it
function glyphOf(s: LoggedSearch): "call" | "cached" | "refused" | "pending" {
  const st = markStyle(s);
  if (st === "cached") return "cached";
  if (st === "refused" || st === "failed") return "refused";
  if (st === "pending") return "pending";
  return "call";
}

const GLYPH_SAID = {
  call: "Spotify search",
  cached: "from the cache",
  refused: "refused or failed",
  pending: "not answered",
} as const;

export default function SearchList({ log, mode, highlight, onHighlight, position, label, litIds = [] }: SearchListProps) {
  const ref = useRef<HTMLOListElement | null>(null);
  // while live the list stays pinned to the newest row, unless the visitor
  // has scrolled up to read (then it is left where they put it)
  const pinned = useRef(true);
  const n = log.searches.length;
  // which edges have more behind them (a 24px fade there)
  const [edges, setEdges] = useState({ top: false, bottom: false });
  const measure = () => {
    const el = ref.current;
    if (!el) return;
    const top = el.scrollTop > 2;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight > 2;
    setEdges((e) => (e.top === top && e.bottom === bottom ? e : { top, bottom }));
  };

  useLayoutEffect(() => {
    const el = ref.current;
    if (el && mode === "live" && pinned.current) el.scrollTop = el.scrollHeight;
    measure();
  }, [n, mode, log.take]);
  useEffect(() => {
    pinned.current = true;
  }, [log.take, mode]);

  const lit = (s: LoggedSearch) =>
    (highlight?.kind === "search" && highlight.take === log.take && highlight.id === s.id) || litIds.includes(s.id);

  return (
    <div className={`search-box search-box--${mode}`}>
      <div className="search-head" aria-hidden>
        <span className="search-time">asked</span>
        <span />
        <span>query</span>
        <span className="search-yield">results → songs</span>
      </div>
      {n === 0 ? (
        <p className="search-empty">
          {log.status === "running"
            ? "None yet — each search lands here as the curator asks it."
            : log.kind === "make"
              ? "No searches."
              : "No searches reported for this take."}
        </p>
      ) : (
        <ol
          ref={ref}
          className={
            `search-list search-list--${mode}` + (edges.top ? " fade-top" : "") + (edges.bottom ? " fade-bottom" : "")
          }
          onScroll={(e) => {
            const el = e.currentTarget;
            pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
            measure();
          }}
          onPointerLeave={() => {
            if (highlight?.kind === "search") onHighlight(null);
          }}
        >
          {log.searches.map((s) => {
            const g = glyphOf(s);
            const made = log.sources ? yieldsOf(log, s.id) : [];
            const used = made.map((i) => label?.(i) ?? null).filter((x): x is string => Boolean(x));
            const title = [s.query, ...used.map((u) => `used for ${u}`)].join("\n");
            const y = yieldText(log, s, position);
            return (
              <li
                key={s.id}
                className={"search-row" + (lit(s) ? " is-lit" : "") + (g === "pending" ? " is-pending" : "")}
                onPointerEnter={() => {
                  if (s.doneAt !== null) onHighlight({ kind: "search", take: log.take, id: s.id });
                }}
              >
                <span className="search-time">{formatAt(s.at)}</span>
                <span className="search-mark" title={GLYPH_SAID[g]}>
                  <MarkGlyph style={g} />
                  <span className="vh">{GLYPH_SAID[g]}: </span>
                </span>
                <span className="search-query" title={title}>
                  {s.query || `search ${s.id}`}
                </span>
                <span className={"search-yield" + (/→ \d/.test(y) ? " search-yield--made" : "")}>{y}</span>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
