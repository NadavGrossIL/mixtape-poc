import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Highlight, type LoggedSearch, type RunLog, formatSeconds, markStyle, yieldsOf } from "../runLog";

// Every search the curator asked, in the order it asked them (2026-11-29,
// design spec §A.4 / §B). A design panel counted "7 searches" in the headline
// and found four listed, so the trail read as decoration: now the list is all
// of them, a repeat is its own row (it was its own call), and once the run
// finishes each row says what it produced on the card ("→ 05 07", or "—").
// Mid-run it says "…": which song came from which search is only known when
// the server sends the run's sources with `done`, and nothing is guessed.
//
// Rows are list markup a screen reader reads, but not focusable: they do
// nothing. Hovering one lights its tick on the chart and the card rows it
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
  // searches lit from elsewhere (a card row's provenance)
  litIds?: number[];
}

const OUTCOME_WORD: Partial<Record<NonNullable<LoggedSearch["outcome"]>, string>> = {
  budget: "refused",
  "repeat-cap": "refused",
  failed: "no answer",
  quota: "no answer",
};

// the last column: what the search came to, as far as is known now
function yieldText(log: RunLog, s: LoggedSearch, mode: SearchListProps["mode"], position: (i: number) => string): string {
  if (s.outcome && OUTCOME_WORD[s.outcome]) return OUTCOME_WORD[s.outcome]!;
  if (s.doneAt === null) return log.status === "running" ? "waiting…" : "no answer";
  if (log.sources) {
    const made = yieldsOf(log, s.id);
    return made.length ? `→ ${made.map(position).join(" ")}` : "—";
  }
  // answered, sources not in yet: they arrive with `done`
  if (log.status === "running") return "…";
  // a run that ended without them (stopped, failed, or an older server):
  // what came back, never what it led to
  if (mode === "halted" && s.count !== null) return `${s.count} found`;
  return "";
}

export function SearchGlyph({ style }: { style: "filled" | "outline" | "dashed" | "pending" }) {
  return (
    <svg className={`search-glyph search-glyph--${style}`} width="10" height="10" viewBox="0 0 10 10" aria-hidden>
      <rect
        x="0.5"
        y="0.5"
        width="9"
        height="9"
        fill={style === "filled" ? "currentColor" : "none"}
        stroke={style === "filled" ? "none" : "currentColor"}
        strokeDasharray={style === "dashed" || style === "pending" ? "2 1.5" : undefined}
      />
    </svg>
  );
}

const GLYPH_SAID = {
  filled: "Spotify search",
  outline: "from cache",
  dashed: "refused",
  pending: "not answered",
} as const;

export default function SearchList({ log, mode, highlight, onHighlight, position, label, litIds = [] }: SearchListProps) {
  const ref = useRef<HTMLOListElement | null>(null);
  // while live the list stays pinned to the newest row, unless the visitor
  // has scrolled up to read (then it is left where they put it)
  const pinned = useRef(true);
  const pos = position ?? ((i: number) => String(i + 1).padStart(2, "0"));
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

  if (n === 0) {
    return (
      <p className="search-empty">
        {log.status === "running"
          ? "None yet — each search lands here as the curator asks it."
          : log.kind === "make"
            ? "No searches."
            : "No searches reported for this take."}
      </p>
    );
  }

  const lit = (s: LoggedSearch) =>
    (highlight?.kind === "search" && highlight.take === log.take && highlight.id === s.id) || litIds.includes(s.id);

  return (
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
        const style = s.doneAt === null && !s.outcome ? "pending" : markStyle(s);
        const made = log.sources ? yieldsOf(log, s.id) : [];
        const used = made
          .map((i) => label?.(i) ?? null)
          .filter((x): x is string => Boolean(x));
        const title = [s.query, ...used.map((u) => `used for ${u}`)].join("\n");
        const y = yieldText(log, s, mode, pos);
        return (
          <li
            key={s.id}
            className={"search-row" + (lit(s) ? " is-lit" : "") + (s.doneAt === null && !s.outcome ? " is-pending" : "")}
            onPointerEnter={() => {
              if (s.doneAt !== null) onHighlight({ kind: "search", take: log.take, id: s.id });
            }}
          >
            <span className="search-time">{formatSeconds(s.at)}</span>
            <span className="search-mark" title={GLYPH_SAID[style]}>
              <SearchGlyph style={style} />
              <span className="vh">{GLYPH_SAID[style]}: </span>
            </span>
            <span className="search-query" title={title}>
              {s.query || `search ${s.id}`}
            </span>
            <span className={"search-yield" + (y.startsWith("→") ? " search-yield--made" : "")}>{y}</span>
          </li>
        );
      })}
    </ol>
  );
}
