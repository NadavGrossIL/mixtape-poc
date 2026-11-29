import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  type Highlight,
  type RunLog,
  type SpotifyStyle,
  type TraceEventRef,
  TRACE,
  callsOf,
  defaultReadout,
  eventOrder,
  eventReadout,
  eventRows,
  eventTime,
  formatAt,
  layoutTrace,
  liveNow,
  searchesOfCall,
  writingCalls,
  yieldsOf,
} from "../runLog";

// The run's trace (2026-11-29, second pass): a trace view of what really
// happened, on one time axis in seconds, one lane per thing that did the
// work. A review panel found the first chart untrue — a "Search" band from
// the start to the first song that was mostly the model thinking — so now:
//   Model    a bar per model call, its real duration (the server times each
//            one); the call that wrote the card says so inside its bar
//   Spotify  each search's request where it ran, two rows because two run
//            at a time, a hairline lead-in while it waited for a slot, cache
//            answers hollow, refusals dashed; the songs' check as one block
//   Songs    a tick per song written
// Durations are bars, instants are marks. No text sits in the plot except a
// label inside its own bar and a bundle's count where it touches nothing;
// detail is in the readout under the axis, and a one-line legend says what
// the Spotify marks mean.
//
// Identity is position and words, never hue: every mark is the cream ink;
// the writing call is the full-strength bar with its label, a stop or
// failure is a cap glyph and words.
//
// The readout is the chart's one text window and is never required: with
// nothing pointed at, it tells the run's story. Pointer hover and the
// keyboard (one tab stop; ←/→ step through every event in time order,
// Home/End, Esc) put one event in it. A visually hidden table lists every
// event too, from the same log.

export interface RunTraceProps {
  log: RunLog;
  // live: the now line moves and the readout follows the newest event
  live: boolean;
  startedAt?: number | null; // performance.now() origin (live)
  finishing?: boolean; // `done` arrived; the card is revealing its checks
  highlight: Highlight;
  onHighlight: (h: Highlight) => void;
  // the card's own label for a write index ("05 Earth, Wind & Fire —
  // September", current order, display titles), when the card is known
  label?: (index: number) => string | null;
  // linked from elsewhere (a card row): searches and a write to light, and
  // the readout to show while nothing on the chart itself is pointed at
  linked?: { searchIds: number[]; writeIndex: number | null; readout: [string, string] | null };
  // an id for the readout, so the panel can point at it
  readoutId?: string;
  // the searches the event on the chart lights (a model call's, a bundle's),
  // so the panel's list lights them too
  onLitSearches?: (ids: number[]) => void;
}

const reduced = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

// re-render at 4 Hz while live (1 Hz under reduced motion): the now line
function useTicker(on: boolean): number {
  const [t, setT] = useState(() => performance.now());
  useEffect(() => {
    if (!on) return;
    const id = window.setInterval(() => setT(performance.now()), reduced() ? 1000 : 250);
    return () => window.clearInterval(id);
  }, [on]);
  return t;
}

type Pointed = { ref: TraceEventRef; bundle?: number[] };

const sameRef = (a: TraceEventRef | null | undefined, b: TraceEventRef | null | undefined) =>
  !!a &&
  !!b &&
  a.lane === b.lane &&
  (a.lane === "model"
    ? a.n === (b as { n: number }).n
    : a.lane === "search"
      ? a.id === (b as { id: number }).id
      : a.lane === "write"
        ? a.index === (b as { index: number }).index
        : true);

// the legend's glyphs: the chart's own marks, drawn the same way
export function MarkGlyph({ style }: { style: SpotifyStyle | "check" | "lead" }) {
  return (
    <svg className={`legend-glyph legend-glyph--${style}`} width="14" height="12" viewBox="0 0 14 12" aria-hidden>
      {style === "call" && <rect x="3" y="1" width="8" height="10" className="trace-call" />}
      {style === "cached" && <rect x="3.5" y="1.5" width="7" height="9" className="trace-cached" />}
      {(style === "refused" || style === "failed" || style === "pending") && (
        <rect x="5.5" y="0.5" width="3" height="11" className="trace-refused" />
      )}
      {style === "tick" && <rect x="5.5" y="0" width="3" height="12" className="trace-call" />}
      {style === "check" && <rect x="1" y="0" width="12" height="12" className="trace-check" />}
      {style === "lead" && <line x1="0" x2="14" y1="6" y2="6" className="trace-lead" />}
    </svg>
  );
}

export default function RunTrace({
  log,
  live,
  startedAt = null,
  finishing = false,
  highlight,
  onHighlight,
  label,
  linked,
  readoutId,
  onLitSearches,
}: RunTraceProps) {
  const ticking = live && log.status === "running";
  const tick = useTicker(ticking);
  const now = ticking && startedAt !== null ? liveNow(log, tick - startedAt) : liveNow(log, 0);
  const L = useMemo(() => layoutTrace(log, now), [log, now]);
  const order = useMemo(() => eventOrder(log), [log]);
  const writing = useMemo(() => writingCalls(log, now), [log, now]);
  const [pointed, setPointed] = useState<Pointed | null>(null);
  const [focused, setFocused] = useState<TraceEventRef | null>(null);
  const [hasFocus, setHasFocus] = useState(false);
  const autoId = useId();
  const rid = readoutId ?? `trace-readout-${autoId}`;
  const svgRef = useRef<SVGSVGElement | null>(null);

  // a stop that no longer exists (a new take shown) is let go
  useEffect(() => {
    setPointed(null);
    setFocused(null);
  }, [log.take]);

  const active: Pointed | null = pointed ?? (focused ? { ref: focused } : null);

  // what the active event lights: searches, songs, a call, the check
  const lit = useMemo(() => {
    const searches = new Set<number>();
    const writes = new Set<number>();
    let call: number | null = null;
    let check = false;
    const songsOf = (id: number) => yieldsOf(log, id).forEach((i) => writes.add(i));
    if (active) {
      const r = active.ref;
      if (r.lane === "model") {
        call = r.n;
        searchesOfCall(log, r.n).forEach((id) => searches.add(id));
        if (writing.has(r.n)) {
          const c = callsOf(log).find((x) => x.n === r.n);
          if (c) log.writes.filter((w) => w.at >= c.at - 1 && w.at <= (c.doneAt ?? Infinity) + 250).forEach((w) => writes.add(w.index));
        }
      } else if (r.lane === "search") {
        (active.bundle ?? [r.id]).forEach((id) => {
          searches.add(id);
          songsOf(id);
        });
      } else if (r.lane === "write") {
        writes.add(r.index);
        log.sources?.find((s) => s.index === r.index)?.from.forEach((id) => searches.add(id));
      } else check = true;
    } else {
      linked?.searchIds.forEach((id) => searches.add(id));
      if (linked?.writeIndex != null) writes.add(linked.writeIndex);
      if (highlight?.kind === "search" && highlight.take === log.take) {
        searches.add(highlight.id);
        songsOf(highlight.id);
      }
    }
    return { searches, writes, call, check };
  }, [active, linked, highlight, log, writing]);

  // the list beside the chart lights what a call or a bundle asked for
  const litKey = active?.ref.lane === "model" || (active?.bundle?.length ?? 0) > 1 ? [...lit.searches].join(",") : "";
  useEffect(() => {
    onLitSearches?.(litKey ? litKey.split(",").map(Number) : []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [litKey]);

  const emit = (p: Pointed | null) => {
    const ref = p?.ref;
    if (!ref) return onHighlight(null);
    if (ref.lane === "search") return onHighlight({ kind: "search", take: log.take, id: ref.id });
    if (ref.lane === "write") {
      const key = log.trackKeys[ref.index];
      // no key yet (the run is live): the sleeve row, by its place
      return onHighlight({ kind: "track", key: key ?? `#${ref.index}` });
    }
    onHighlight(null);
  };

  const fallback = defaultReadout(log, { finishing, now });
  const readout: [string, string] = active
    ? eventReadout(log, active.ref, label, active.bundle)
    : (linked?.readout ?? fallback);

  // the x a lit event sits at, for the crosshair
  const litX = active ? L.x(eventTime(log, active.ref)) : null;

  // pointer: what is under it in the lane it is in (any lane below the
  // axis), else the nearest within 12px
  const onMove = (e: React.PointerEvent<SVGRectElement>) => {
    const svg = svgRef.current;
    if (!svg) return;
    const box = svg.getBoundingClientRect();
    const sx = ((e.clientX - box.left) / box.width) * TRACE.width;
    const sy = ((e.clientY - box.top) / box.height) * TRACE.height;
    const lane = sy < TRACE.lanes.model[1] ? "model" : sy < TRACE.lanes.spotify[1] ? "spotify" : sy < TRACE.axisY ? "songs" : null;
    const dist = (a: number, w: number) => (sx < a ? a - sx : sx > a + w ? sx - (a + w) : 0);
    let best: { p: Pointed; d: number } | null = null;
    const offer = (p: Pointed, d: number) => {
      if (d <= 12 && (!best || d < best.d)) best = { p, d };
    };
    if (!lane || lane === "model") for (const b of L.bars) offer({ ref: { lane: "model", n: b.n } }, dist(b.x, b.w));
    if (!lane || lane === "spotify") {
      for (const m of L.spotify) {
        if (m.style === "pending") continue;
        offer({ ref: { lane: "search", id: m.ids[0]! }, bundle: m.ids.length > 1 ? m.ids : undefined }, dist(m.x, m.w));
      }
      if (L.check && log.checks.length) offer({ ref: { lane: "check" } }, dist(L.check.x, L.check.w));
    }
    if (!lane || lane === "songs") for (const w of L.writeMarks) offer({ ref: { lane: "write", index: w.index } }, dist(w.x - 1.5, 3));
    const p = (best as { p: Pointed } | null)?.p ?? null;
    if (!sameRef(p?.ref, pointed?.ref) && (p || pointed)) {
      setPointed(p);
      emit(p);
    }
  };

  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!order.length) return;
    const i = focused ? order.findIndex((r) => sameRef(r, focused)) : -1;
    let next: TraceEventRef | null | undefined;
    if (e.key === "ArrowRight") next = order[Math.min(order.length - 1, i + 1)];
    else if (e.key === "ArrowLeft") next = order[i <= 0 ? 0 : i - 1];
    else if (e.key === "Home") next = order[0];
    else if (e.key === "End") next = order[order.length - 1];
    else if (e.key === "Escape") next = null;
    else return;
    e.preventDefault();
    setFocused(next ?? null);
    emit(next ? { ref: next } : null);
  };

  const [l1, l2] = fallback;
  const ariaLabel = `Timeline of this run: model calls, Spotify's work and the songs written, on one time axis. ${l1}${
    l2 ? `. ${l2}` : ""
  }. Use the arrow keys to step through every event.`;

  const [m0, m1] = TRACE.lanes.model;
  const [, s1] = TRACE.lanes.spotify;
  const rowY = TRACE.rows;
  const anyLit = lit.searches.size > 0 || lit.writes.size > 0 || lit.call !== null || lit.check;

  return (
    <div className="run-trace">
      <div
        className="run-trace-chart"
        tabIndex={0}
        role="group"
        aria-roledescription="timeline"
        aria-label={ariaLabel}
        aria-describedby={rid}
        onKeyDown={onKey}
        onFocus={() => setHasFocus(true)}
        onBlur={() => {
          setHasFocus(false);
          if (focused) {
            setFocused(null);
            emit(null);
          }
        }}
      >
        <svg
          ref={svgRef}
          className={"run-trace-svg" + (anyLit ? " has-lit" : "")}
          width="100%"
          viewBox={`0 0 ${TRACE.width} ${TRACE.height}`}
          aria-hidden
          data-domain={L.domain}
        >
          <defs>
            <pattern id={`hatch-${autoId}`} width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <line x1="0" y1="0" x2="0" y2="4" className="trace-hatch" />
            </pattern>
          </defs>

          {/* gridlines at each tick, behind everything */}
          {L.ticks.map((k) => (
            <line key={`g${k.t}`} className="trace-grid" x1={k.x} x2={k.x} y1={0} y2={TRACE.axisY} />
          ))}
          {[m1, s1].map((y) => (
            <line key={y} className="trace-grid" x1={TRACE.x0} x2={TRACE.x1} y1={y} y2={y} />
          ))}
          <line className="trace-axis" x1={TRACE.x0} x2={TRACE.x1} y1={TRACE.axisY} y2={TRACE.axisY} />

          {/* lane labels */}
          <text className={"trace-lane" + (L.modelKnown || !L.modelNote ? "" : " trace-lane--off")} x={TRACE.labelX} y={20} textAnchor="end">
            Model
          </text>
          <text className="trace-lane" x={TRACE.labelX} y={51} textAnchor="end">
            Spotify
          </text>
          <text className="trace-lane" x={TRACE.labelX} y={79} textAnchor="end">
            Songs
          </text>

          {/* an older server: no model lane rather than a guessed one */}
          {L.modelNote && (
            <text className="trace-note" x={TRACE.x0 + 6} y={20}>
              model calls not reported
            </text>
          )}

          {/* the model's calls */}
          {L.bars.map((b) => (
            <g
              key={`m${b.n}`}
              className={
                "trace-bar" +
                (b.writes ? " trace-bar--write" : "") +
                (b.failed ? " trace-bar--failed" : "") +
                (b.open ? " trace-bar--open" : "") +
                (lit.call === b.n ? " is-lit" : "")
              }
            >
              <rect x={b.x} y={TRACE.bar[0]} width={b.w} height={TRACE.bar[1] - TRACE.bar[0]} rx={1.5} />
              {b.label && (
                <text x={b.x + 5} y={20} className="trace-bar-label">
                  {b.label}
                </text>
              )}
            </g>
          ))}

          {/* a seed playlist being read: Spotify's work, hatched */}
          {L.seed && L.seed.w > 0 && (
            <rect x={L.seed.x} y={rowY[0][0]} width={L.seed.w} height={rowY[1][1] - rowY[0][0]} fill={`url(#hatch-${autoId})`} />
          )}

          {/* Spotify: each search where it ran */}
          {L.spotify.map((mk) => {
            const [y0, y1] = rowY[mk.row];
            const on = mk.ids.some((id) => lit.searches.has(id));
            const mid = (y0 + y1) / 2;
            return (
              <g key={`s${mk.ids[0]}`} className={`trace-search trace-search--${mk.style}${on ? " is-lit" : ""}`}>
                {mk.lead !== null && <line className="trace-lead" x1={mk.lead} x2={mk.x} y1={mid} y2={mid} />}
                {mk.sep && <rect className="trace-sep" x={mk.x - 1} y={y0} width={1} height={y1 - y0} />}
                {mk.style === "cached" ? (
                  <rect className="trace-cached" x={mk.x + 0.5} y={y0 + 1.5} width={Math.max(1, mk.w - 1)} height={y1 - y0 - 3} />
                ) : mk.style === "refused" || mk.style === "pending" || mk.style === "failed" ? (
                  <rect className="trace-refused" x={mk.x + 0.5} y={y0 + 0.5} width={Math.max(1, mk.w - 1)} height={y1 - y0 - 1} />
                ) : (
                  <rect className="trace-call" x={mk.x} y={y0} width={mk.w} height={y1 - y0} />
                )}
                {mk.countLabel && (
                  <text className="trace-count" x={mk.countLabel.x} y={y1} textAnchor={mk.countLabel.anchor}>
                    ×{mk.ids.length}
                  </text>
                )}
              </g>
            );
          })}

          {/* the songs' check: one block at the end */}
          {L.check && (
            <rect
              className={"trace-check" + (lit.check ? " is-lit" : "") + (L.check.open ? " trace-check--open" : "")}
              x={L.check.x}
              y={rowY[0][0]}
              width={L.check.w}
              height={rowY[1][1] - rowY[0][0]}
            />
          )}

          {/* songs written */}
          {L.writeMarks.map((m) => (
            <rect
              key={`w${m.index}`}
              className={"trace-song" + (lit.writes.has(m.index) ? " is-lit" : "")}
              x={m.x - 1.5}
              y={TRACE.songTick[0]}
              width={3}
              height={TRACE.songTick[1] - TRACE.songTick[0]}
            />
          ))}

          {/* stop / failure / time-out marker */}
          {L.end && (
            <g className="trace-end">
              <line x1={L.end.x} x2={L.end.x} y1={0} y2={TRACE.axisY} />
              {L.end.kind === "stopped" ? (
                <rect x={L.end.x - 3.5} y={-3} width={7} height={7} />
              ) : (
                <path d={`M${L.end.x - 3.5} -3 l7 7 M${L.end.x + 3.5} -3 l-7 7`} />
              )}
            </g>
          )}

          {/* now line (live) */}
          {L.nowX !== null && <line className="trace-now" x1={L.nowX} x2={L.nowX} y1={m0} y2={TRACE.axisY} />}

          {/* crosshair at the event in the readout */}
          {litX !== null && <line className="trace-cross" x1={litX} x2={litX} y1={0} y2={TRACE.axisY} />}

          {/* axis ticks and labels */}
          {L.ticks.map((k, i) => (
            <g key={`t${k.t}`}>
              <line className="trace-axis" x1={k.x} x2={k.x} y1={TRACE.axisY} y2={TRACE.axisY + 4} />
              {k.label && (
                <text className="trace-tick" x={k.x} y={TRACE.tickLabelY} textAnchor={i === 0 ? "start" : "middle"}>
                  {k.label}
                </text>
              )}
            </g>
          ))}
          {L.totalLabel && (
            <text className="trace-total" x={L.totalLabel.x} y={TRACE.tickLabelY} textAnchor="end">
              {L.totalLabel.text}
            </text>
          )}

          {/* the hit layer: hover finds what is under the pointer */}
          <rect
            className="trace-hit"
            x={TRACE.x0 - 12}
            y={0}
            width={TRACE.x1 - TRACE.x0 + 20}
            height={TRACE.height}
            onPointerMove={onMove}
            onPointerLeave={() => {
              if (pointed) {
                setPointed(null);
                emit(focused ? { ref: focused } : null);
              }
            }}
          />
        </svg>
      </div>

      {/* T10: what the Spotify marks mean, in one line */}
      <p className="run-legend" aria-hidden>
        <span>
          <MarkGlyph style="call" />
          search
        </span>
        <span>
          <MarkGlyph style="lead" />
          queued
        </span>
        <span>
          <MarkGlyph style="cached" />
          cache
        </span>
        <span>
          <MarkGlyph style="refused" />
          refused
        </span>
        <span>
          <MarkGlyph style="check" />
          check
        </span>
      </p>

      <div className="run-readout" id={rid} aria-live={hasFocus ? "polite" : "off"}>
        <p className="run-readout-1">{readout[0]}</p>
        <p className="run-readout-2">{readout[1]}</p>
      </div>

      <EventTable log={log} label={label} />
    </div>
  );
}

// the text equivalent of the chart: every event, from the same log
function EventTable({ log, label }: { log: RunLog; label?: (index: number) => string | null }) {
  const rows = eventRows(log, label);
  return (
    <table className="vh">
      <caption>Every event in this run</caption>
      <thead>
        <tr>
          <th scope="col">time</th>
          <th scope="col">who</th>
          <th scope="col">detail</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i}>
            <td>{formatAt(r.t)}</td>
            <td>{r.kind}</td>
            <td>{r.detail}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
