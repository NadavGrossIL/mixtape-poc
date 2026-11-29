import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  type Highlight,
  type RunLog,
  type TraceEventRef,
  TRACE,
  checkSummary,
  defaultReadout,
  eventOrder,
  eventTime,
  formatSeconds,
  layoutTrace,
  liveNow,
  phaseTenths,
  songName,
  songNumber,
  sourceLine,
  yieldsOf,
} from "../runLog";

// The run's trace (2026-11-29, design spec §A.5–A.7): a swimlane timeline —
// one time axis in seconds, three lanes by phase (Search, Write, Check), every
// event a mark at the moment it happened. It replaced a single stacked bar a
// design panel called "too slight to count": two segments, no scale, no
// events, no check phase, and a total that disagreed with the clock.
//
// Identity is carried by position (the lane) and the lane labels, never by
// colour: every mark is the same cream ink; outcomes differ by fill, outline
// and dash; a stop or failure by its cap glyph and words.
//
// Search marks sit at the moment each search was ANSWERED. Not ask→answer
// bars: the curator asks for up to nine searches at once and two run at a
// time (server searchStep.ts), so the bars would share a start and their
// lengths would mostly be queueing. Asked-but-unanswered searches have no
// answer time, so they are counted in a "+3 waiting" label, not drawn.
//
// The readout under the axis is the chart's one text window and is never
// required: with nothing hovered it tells the run's story in words. Pointer
// hover and the keyboard (one tab stop; ←/→ step through every event in
// time order, Home/End, Esc) put one event in it. A visually hidden table
// lists every event too, from the same log.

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
  // linked from elsewhere (a card row): ticks and a write to outline, and
  // the readout to show while nothing on the chart itself is pointed at
  linked?: { searchIds: number[]; writeIndex: number | null; readout: [string, string] | null };
  // an id for the readout, so the panel can point at it
  readoutId?: string;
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

const OUTCOME_LINE = {
  budget: "refused: the run's search allowance was used up",
  "repeat-cap": "refused: the run's repeat searches were used up",
  failed: "Spotify didn't answer",
  quota: "Spotify's daily limit ran out",
} as const;

// the two readout lines for one event
export function eventReadout(
  log: RunLog,
  ref: TraceEventRef,
  label?: (index: number) => string | null
): [string, string] {
  if (ref.lane === "search") {
    const s = log.searches.find((x) => x.id === ref.id)!;
    const parts = [`Search ${s.id}`];
    if (s.doneAt !== null) parts.push(`answered at ${formatSeconds(s.doneAt)} (asked at ${formatSeconds(s.at)})`);
    if (s.outcome && s.outcome !== "results") parts.push(OUTCOME_LINE[s.outcome]);
    else {
      if (s.count !== null) parts.push(`${s.count} ${s.count === 1 ? "result" : "results"}`);
      if (s.cached) parts.push("from cache, no Spotify call");
    }
    if (log.sources) {
      const made = yieldsOf(log, s.id);
      parts.push(
        made.length
          ? `used for ${made.map((i) => (label?.(i) ?? songNumber(i)).slice(0, 2)).join(", ")}`
          : "used for nothing on the card"
      );
    }
    return [`“${s.query}”`, parts.join(" · ")];
  }
  if (ref.lane === "write") {
    const w = log.writes.find((x) => x.index === ref.index)!;
    const name = label?.(w.index) ?? `${songNumber(w.index)} ${songName(w)}`;
    const verb = log.kind === "make" ? "written" : "rewritten";
    const src = sourceLine(log, w.index);
    const tail = src
      ? ` · ${src.line}`
      : log.status === "running"
        ? " · source known when the run finishes"
        : "";
    return [name, `${verb} at ${formatSeconds(w.at)}${tail}`];
  }
  const missed = log.checks.filter((c) => !c.resolved).map((c) => songNumber(c.index));
  const found = log.checks.length - missed.length;
  const t = phaseTenths(log);
  const head = `${log.checks.length} checked in ${formatSeconds(t.checking * 100)} — ${found} found${
    missed.length ? `, ${missed.length} unverified (${missed.join(", ")})` : ""
  }`;
  return [
    head,
    log.kind === "make"
      ? "Spotify answered all at once; the card showed them one at a time."
      : "Each changed song was looked up on Spotify.",
  ];
}

function kindWord(ref: TraceEventRef) {
  return ref.lane === "search" ? "search" : ref.lane === "write" ? "write" : "check";
}

const sameRef = (a: TraceEventRef | null, b: TraceEventRef | null) =>
  !!a &&
  !!b &&
  a.lane === b.lane &&
  (a.lane === "search" ? a.id === (b as { id: number }).id : a.lane === "write" ? a.index === (b as { index: number }).index : true);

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
}: RunTraceProps) {
  const ticking = live && log.status === "running";
  const tick = useTicker(ticking);
  const now = ticking && startedAt !== null ? liveNow(log, tick - startedAt) : liveNow(log, 0);
  const L = useMemo(() => layoutTrace(log, now), [log, now]);
  const order = useMemo(() => eventOrder(log), [log]);
  const [pointed, setPointed] = useState<TraceEventRef | null>(null);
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

  const active = pointed ?? focused;
  const emit = (ref: TraceEventRef | null) => {
    if (!ref) return onHighlight(null);
    if (ref.lane === "search") return onHighlight({ kind: "search", take: log.take, id: ref.id });
    if (ref.lane === "write") {
      const key = log.trackKeys[ref.index];
      // no key yet (the run is live): the sleeve row, by its place
      return onHighlight({ kind: "track", key: key ?? `#${ref.index}` });
    }
    onHighlight(null);
  };

  const fallback = defaultReadout(log, { finishing });
  const readout: [string, string] = active
    ? eventReadout(log, active, label)
    : (linked?.readout ?? fallback);

  // marks lit: the event pointed/focused, or what a card row links to
  const litSearch = (id: number) =>
    (active?.lane === "search" && active.id === id) ||
    (!active && (linked?.searchIds.includes(id) ?? false)) ||
    (!active && highlight?.kind === "search" && highlight.take === log.take && highlight.id === id);
  const litWrite = (index: number) =>
    (active?.lane === "write" && active.index === index) || (!active && linked?.writeIndex === index);
  const litCheck = active?.lane === "check";

  // the x a lit event sits at, for the crosshair
  const litX = (() => {
    if (active) return L.x(eventTime(log, active));
    return null;
  })();

  // pointer: the nearest event in the lane under the pointer (any lane below
  // the axis), within 24px
  const onMove = (e: React.PointerEvent<SVGRectElement>) => {
    const svg = svgRef.current;
    if (!svg) return;
    const box = svg.getBoundingClientRect();
    const sx = ((e.clientX - box.left) / box.width) * TRACE.width;
    const sy = ((e.clientY - box.top) / box.height) * TRACE.height;
    const lane = sy < 40 ? "search" : sy < 72 ? "write" : sy < 104 ? "check" : null;
    let best: { ref: TraceEventRef; d: number } | null = null;
    for (const ref of order) {
      if (lane && ref.lane !== lane) continue;
      let ex = L.x(eventTime(log, ref));
      if (ref.lane === "check" && L.checks?.mode === "bundle") {
        // the bundle is a box: anywhere on it, or on its label, is it
        const b = L.checks;
        const lo = Math.min(b.x, b.anchor === "end" ? b.labelX - 240 : b.x);
        const hi = Math.max(b.x + b.w, b.anchor === "start" ? b.labelX + 240 : b.x + b.w);
        ex = sx < lo ? lo : sx > hi ? hi : sx;
      }
      const d = Math.abs(ex - sx);
      if (d <= 24 && (!best || d < best.d)) best = { ref, d };
    }
    const ref = best?.ref ?? null;
    if (!sameRef(ref, pointed) && (ref || pointed)) {
      setPointed(ref);
      emit(ref);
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
    emit(next ?? null);
  };

  const [l1, l2] = fallback;
  const ariaLabel = `Timeline of this run. ${l1}${l2 ? `. ${l2}` : ""}. Use the arrow keys to step through every event.`;
  const domainKey = L.domain; // marks re-position (animated) when the scale changes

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
          className="run-trace-svg"
          width="100%"
          viewBox={`0 0 ${TRACE.width} ${TRACE.height}`}
          aria-hidden
          data-domain={domainKey}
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
          {/* lane rules; the Check rule is the axis */}
          {[40, 72].map((y) => (
            <line key={y} className="trace-grid" x1={TRACE.x0} x2={TRACE.x1} y1={y} y2={y} />
          ))}
          <line className="trace-axis" x1={TRACE.x0} x2={TRACE.x1} y1={TRACE.axisY} y2={TRACE.axisY} />

          {/* lane labels */}
          <text className="trace-lane" x={TRACE.labelX} y={25} textAnchor="end">
            Search
          </text>
          <text className="trace-lane" x={TRACE.labelX} y={61} textAnchor="end">
            {log.kind === "make" ? "Write" : "Rewrite"}
          </text>
          <text className="trace-lane" x={TRACE.labelX} y={93} textAnchor="end">
            Check
          </text>

          {/* phase washes, and the seed part hatched ("reading your playlist") */}
          {L.washes.map((w) => {
            const [y0, y1] = w.lane === "search" ? [4, 36] : w.lane === "write" ? [44, 68] : [76, 100];
            return <rect key={w.lane} className="trace-wash" x={w.x} y={y0} width={w.w} height={y1 - y0} rx={2} />;
          })}
          {L.seedHatch && L.seedHatch.w > 0 && (
            <rect x={L.seedHatch.x} y={4} width={L.seedHatch.w} height={32} rx={2} fill={`url(#hatch-${autoId})`} />
          )}
          {L.noSearches && (
            <text className="trace-note" x={TRACE.x0 + 8} y={24}>
              no searches reported
            </text>
          )}

          {/* search ticks at answer time */}
          {L.searchMarks.map((m) => (
            <g key={`s${m.id}`} className="trace-mark-g" style={{ transform: `translateX(${m.x}px)` }}>
              {m.sep && <rect className="trace-sep" x={-1} y={10} width={1} height={20} />}
              <rect
                className={`trace-mark trace-mark--${m.style}${litSearch(m.id) ? " is-lit" : ""}`}
                x={m.style === "filled" ? -1.5 : -1}
                y={m.style === "filled" ? 10 : 10.5}
                width={m.style === "filled" ? 3 : 2}
                height={m.style === "filled" ? 20 : 19}
              />
            </g>
          ))}
          {L.waiting && (
            <text className="trace-waiting" x={L.waiting.x} y={25} textAnchor={L.waiting.anchor}>
              +{L.waiting.count} waiting
            </text>
          )}

          {/* writes */}
          {L.writeMarks.map((m) => (
            <g key={`w${m.index}`} className="trace-mark-g" style={{ transform: `translateX(${m.x}px)` }}>
              <rect className={`trace-mark trace-mark--filled${litWrite(m.index) ? " is-lit" : ""}`} x={-1.5} y={48} width={3} height={16} />
            </g>
          ))}

          {/* checks: ticks, or one bundle with its direct label */}
          {L.checks?.mode === "ticks" &&
            L.checks.marks.map((m) => (
              <g key={`c${m.index}`} className="trace-mark-g" style={{ transform: `translateX(${m.x}px)` }}>
                <rect
                  className={`trace-mark trace-mark--${m.resolved ? "filled" : "outline"}${litCheck ? " is-lit" : ""}`}
                  x={m.resolved ? -1.5 : -1}
                  y={m.resolved ? 80 : 80.5}
                  width={m.resolved ? 3 : 2}
                  height={m.resolved ? 16 : 15}
                />
              </g>
            ))}
          {L.checks?.mode === "bundle" && (
            <g className="trace-mark-g trace-bundle">
              <rect className={`trace-mark trace-mark--filled${litCheck ? " is-lit" : ""}`} x={L.checks.x} y={80} width={L.checks.w} height={16} />
              <text className="trace-bundle-label" x={L.checks.labelX} y={92} textAnchor={L.checks.anchor}>
                {L.checks.label}
              </text>
            </g>
          )}

          {/* stop / failure marker */}
          {L.end && (
            <g className="trace-end">
              <line x1={L.end.x} x2={L.end.x} y1={0} y2={TRACE.axisY} />
              {L.end.kind === "stopped" ? (
                <rect x={L.end.x - 3} y={0} width={6} height={6} />
              ) : (
                <path d={`M${L.end.x - 3} 0 l6 6 M${L.end.x + 3} 0 l-6 6`} />
              )}
            </g>
          )}

          {/* now line (live) */}
          {L.nowX !== null && <line className="trace-now" x1={L.nowX} x2={L.nowX} y1={0} y2={TRACE.axisY} />}

          {/* crosshair at the event in the readout */}
          {litX !== null && <line className="trace-cross" x1={litX} x2={litX} y1={0} y2={TRACE.axisY} />}

          {/* axis ticks and labels */}
          {L.ticks.map((k, i) => (
            <g key={`t${k.t}`}>
              <line className="trace-axis" x1={k.x} x2={k.x} y1={TRACE.axisY} y2={TRACE.axisY + 4} />
              {k.label && (
                <text className="trace-tick" x={k.x} y={TRACE.tickLabelY} textAnchor={i === 0 ? "start" : k.x > TRACE.x1 - 16 ? "end" : "middle"}>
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

          {/* the hit layer: hover finds the nearest event in the lane */}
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
                emit(focused);
              }
            }}
          />
        </svg>
      </div>

      <div className={readout[1] ? "run-readout" : "run-readout run-readout--one"} id={rid} aria-live={hasFocus ? "polite" : "off"}>
        <p className="run-readout-1">{readout[0]}</p>
        <p className="run-readout-2">{readout[1]}</p>
      </div>

      <EventTable log={log} label={label} />
    </div>
  );
}

// the text equivalent of the chart: every event, from the same log
function EventTable({ log, label }: { log: RunLog; label?: (index: number) => string | null }) {
  const rows: { t: number; kind: string; detail: string }[] = [];
  if (log.marks.seedAt !== null) rows.push({ t: log.marks.seedAt, kind: "start", detail: "reading your playlist" });
  for (const s of log.searches) {
    rows.push({ t: s.at, kind: "search asked", detail: `“${s.query}” (search ${s.id})` });
    if (s.doneAt !== null) {
      const [, l2] = eventReadout(log, { lane: "search", id: s.id }, label);
      rows.push({ t: s.doneAt, kind: "search answered", detail: `“${s.query}”: ${l2}` });
    }
  }
  for (const w of log.writes) {
    const [l1, l2] = eventReadout(log, { lane: "write", index: w.index }, label);
    rows.push({ t: w.at, kind: kindWord({ lane: "write", index: w.index }), detail: `${l1}; ${l2}` });
  }
  if (log.checks.length) rows.push({ t: eventTime(log, { lane: "check" }), kind: "check", detail: checkSummary(log) });
  if (log.status !== "running" && log.totalMs !== null)
    rows.push({ t: log.totalMs, kind: "end", detail: log.status === "done" ? "finished" : log.status });
  rows.sort((a, b) => a.t - b.t);
  return (
    <table className="vh">
      <caption>Every event in this run</caption>
      <thead>
        <tr>
          <th scope="col">time</th>
          <th scope="col">kind</th>
          <th scope="col">detail</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i}>
            <td>{formatSeconds(r.t)}</td>
            <td>{r.kind}</td>
            <td>{r.detail}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
