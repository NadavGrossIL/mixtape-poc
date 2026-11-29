// One run, as it was observed (2026-11-29): every search the curator asked,
// when Spotify answered it, each song written, each check, and how the run
// ended, all on ONE timeline. The run panel (RunPanel.tsx) draws it live
// while the curator works and keeps it as the record beside the card.
//
// Why a log beside the card and never on it: the card is POSTed back on a
// refine (re-sent to the model, parsed by the server's WireCardSchema) and
// undo depends on its object identity, so nothing about the run may ride on
// a MixCard or a Track. Logs are kept in App state, one per take.
//
// One clock (the design panel saw "0:26" beside "25s in all"): the origin is
// performance.now() taken just before the fetch; every event is stamped with
// its `arrival` on that clock. Events the server stamps with `at` (ms since
// ITS stream start) are placed at `at`; `skew` = min(arrival − at) over them,
// and an event without `at` is placed at arrival − skew. So every mark is on
// the server's timeline, the live "now" is clientElapsed − skew, and the
// total is that same "now" at the instant the run ended — the frozen clock
// and the total are one expression, never two clocks. `done.trace.totalMs`
// (the server's own end) is deliberately not shown.
//
// Pure: no React, no DOM, no clock. Unit-tested in server/test/runLog.test.ts.

import type { SearchOutcome, TrackSource, RunTrace } from "./types.ts";
import { displayTitle } from "./displayTitle.ts";

export type RunKind = "make" | "refine" | "replace";

export interface LoggedSearch {
  id: number; // server id (1, 2, 3…); client counts 1.. when absent
  query: string;
  at: number; // ms on the run's timeline: when it was ASKED
  doneAt: number | null; // when `searched` answered; null while pending / never answered
  outcome: SearchOutcome | null;
  cached: boolean;
  count: number | null; // rows that came back
}
export interface LoggedWrite {
  index: number;
  artist: string;
  title: string;
  at: number;
}
export interface LoggedCheck {
  index: number;
  resolved: boolean;
  at: number;
}

export interface RunLog {
  kind: RunKind;
  take: number; // 1 for the first make; card side assigns refines/replaces
  ask: string; // the prompt, the refine note, or "" for a replace
  status: "running" | "done" | "stopped" | "failed";
  searches: LoggedSearch[]; // every asked search, in id order, duplicates kept
  writes: LoggedWrite[]; // songs written (make) or rows changed (refine), in arrival order
  checks: LoggedCheck[];
  marks: {
    seedAt: number | null; // "seeding" arrived (playlist read)
    curateAt: number | null; // "curating" / "adjusting"
    firstWriteAt: number | null;
    checkAt: number | null; // "curated" / "adjusted"
    endAt: number | null; // done / stop / error
  };
  totalMs: number | null; // set at end (one clock, above)
  sources: TrackSource[] | null; // done.trace.tracks; null when the server sent none
  rounds: number | null; // model calls (curated.rounds / trace.rounds)
  searchCount: number; // trace.searchCount when present, else searches.length
  changed: number[]; // refine/replace: 0-based positions changed (from `change` indexes)
  trackKeys: string[]; // trackId per write index, filled when the card arrives (provenance join)
  skew: number;
  // whether any event with a server `at` has arrived yet: skew is 0 until
  // then, and the first one re-bases what was placed before it. Optional so
  // a log stored before it existed still reads.
  skewSeen?: boolean;
}

// `ms` on searched and `rounds` on checking are optional additions to the
// published contract: `ms` lets an out-of-order answer place its ask, and
// `rounds` is curated.rounds / adjusted.rounds.
export type RunLogEvent =
  | { type: "seeding"; at?: number; arrival: number }
  | { type: "curating"; at?: number; arrival: number }
  | { type: "search"; id?: number; query: string; at?: number; arrival: number }
  | {
      type: "searched";
      id: number;
      outcome: SearchOutcome;
      cached: boolean;
      count?: number;
      ms?: number;
      at: number;
      arrival: number;
    }
  | { type: "write"; index: number; artist: string; title: string; at?: number; arrival: number }
  | { type: "checking"; at?: number; rounds?: number; arrival: number } // "curated" / "adjusted"
  | { type: "check"; index: number; resolved: boolean; at?: number; arrival: number }
  | { type: "end"; status: "done" | "stopped" | "failed"; trace?: RunTrace | null; arrival: number }
  | { type: "keys"; keys: string[] }; // trackId per index, on card arrival

export type TraceEventRef =
  | { lane: "search"; id: number }
  | { lane: "write"; index: number }
  | { lane: "check" };

// Search ids restart at 1 in every run, so a search is (take, id). A card-row
// hover resolves its key to the take that wrote it.
export type Highlight =
  | { kind: "search"; take: number; id: number }
  | { kind: "track"; key: string }
  | null;

// `take` is an addition to the published contract: which run the line is
// about, so a readout on another take's tab can prefix "Take 1 · ".
export interface Provenance {
  line: string;
  searchIds: number[];
  take?: number;
}

export function newRunLog(kind: RunKind, take: number, ask: string): RunLog {
  return {
    kind,
    take,
    ask,
    status: "running",
    searches: [],
    writes: [],
    checks: [],
    marks: { seedAt: null, curateAt: null, firstWriteAt: null, checkAt: null, endAt: null },
    totalMs: null,
    sources: null,
    rounds: null,
    searchCount: 0,
    changed: [],
    trackKeys: [],
    skew: 0,
    skewSeen: false,
  };
}

// ── the reducer ──

const shift = (t: number | null, by: number) => (t === null ? null : Math.max(0, t - by));

// a server `at` arrived: skew = min(arrival − at), never below 0. The first
// one re-bases the marks placed before it (at arrival − 0), so a mark is
// never right of the live "now" (liveNow).
function withSkew(log: RunLog, arrival: number, at: number): RunLog {
  const d = Math.max(0, arrival - at);
  if (!log.skewSeen) {
    return {
      ...log,
      skew: d,
      skewSeen: true,
      marks: {
        ...log.marks,
        seedAt: shift(log.marks.seedAt, d),
        curateAt: shift(log.marks.curateAt, d),
        firstWriteAt: shift(log.marks.firstWriteAt, d),
        checkAt: shift(log.marks.checkAt, d),
      },
      searches: log.searches.map((s) => s),
      writes: log.writes.map((w) => ({ ...w, at: Math.max(0, w.at - d) })),
      checks: log.checks.map((c) => ({ ...c, at: Math.max(0, c.at - d) })),
    };
  }
  return d < log.skew ? { ...log, skew: d } : log;
}

// where an event lands on the run's timeline
function place(log: RunLog, e: { at?: number; arrival: number }): number {
  return typeof e.at === "number" ? Math.max(0, e.at) : Math.max(0, e.arrival - log.skew);
}

export function runLogReducer(log: RunLog, e: RunLogEvent): RunLog {
  if (e.type === "keys") return { ...log, trackKeys: [...e.keys] };
  // a finished run is a record: nothing after its end rewrites it
  if (log.status !== "running") return log;
  let next = log;
  if ("at" in e && typeof e.at === "number" && "arrival" in e) next = withSkew(next, e.arrival, e.at);
  switch (e.type) {
    case "seeding":
      if (next.marks.seedAt !== null) return next;
      return { ...next, marks: { ...next.marks, seedAt: place(next, e) } };
    case "curating":
      if (next.marks.curateAt !== null) return next;
      return { ...next, marks: { ...next.marks, curateAt: place(next, e) } };
    case "search": {
      const query = e.query.trim();
      const at = place(next, e);
      if (typeof e.id === "number") {
        // duplicates are KEPT when ids are present: each was its own call
        const known = next.searches.find((s) => s.id === e.id);
        const searches = known
          ? next.searches.map((s) => (s.id === e.id ? { ...s, query: query || s.query, at: Math.min(s.at, at) } : s))
          : [...next.searches, blankSearch(e.id, query, at)].sort((a, b) => a.id - b.id);
        return { ...next, searches, searchCount: Math.max(next.searchCount, searches.length) };
      }
      // a legacy event with no id: an empty query says nothing, and the same
      // query twice in a row is one line (the old rule, kept only here)
      if (!query || next.searches.at(-1)?.query === query) return next;
      const id = (next.searches.at(-1)?.id ?? 0) + 1;
      const searches = [...next.searches, blankSearch(id, query, at)];
      return { ...next, searches, searchCount: Math.max(next.searchCount, searches.length) };
    }
    case "searched": {
      const doneAt = Math.max(0, e.at);
      const answer = {
        doneAt,
        outcome: e.outcome,
        cached: e.cached,
        count: typeof e.count === "number" ? e.count : null,
      };
      const known = next.searches.some((s) => s.id === e.id);
      const searches = known
        ? next.searches.map((s) => (s.id === e.id ? { ...s, ...answer } : s))
        : // answered before it was asked (out of order): its ask is the answer
          // minus its duration, when the server said how long it took
          [...next.searches, { ...blankSearch(e.id, "", Math.max(0, doneAt - (e.ms ?? 0))), ...answer }].sort(
            (a, b) => a.id - b.id
          );
      return { ...next, searches, searchCount: Math.max(next.searchCount, searches.length) };
    }
    case "write": {
      const at = place(next, e);
      const w = { index: e.index, artist: e.artist, title: e.title, at };
      // the same row twice (a refine rewriting it) keeps the last
      const writes = [...next.writes.filter((x) => x.index !== e.index), w];
      const changed =
        next.kind === "make" || next.changed.includes(e.index) ? next.changed : [...next.changed, e.index];
      return {
        ...next,
        writes,
        changed,
        marks: { ...next.marks, firstWriteAt: next.marks.firstWriteAt ?? at },
      };
    }
    case "checking": {
      const rounds = typeof e.rounds === "number" ? e.rounds : next.rounds;
      if (next.marks.checkAt !== null) return { ...next, rounds };
      return { ...next, rounds, marks: { ...next.marks, checkAt: place(next, e) } };
    }
    case "check": {
      const c = { index: e.index, resolved: e.resolved, at: place(next, e) };
      return { ...next, checks: [...next.checks.filter((x) => x.index !== e.index), c] };
    }
    case "end": {
      // one source for the end: the same "now" the clock was reading the
      // instant done / stop / error arrived, never left of a drawn mark
      const total = Math.max(lastMarkAt(next), e.arrival - next.skew, 0);
      const t = e.trace ?? null;
      let searches = next.searches;
      if (t) {
        // a search the stream never reported (it was cut, or older events)
        // still belongs on the record: the trace lists them
        const have = new Set(searches.map((s) => s.id));
        const missing = t.searches
          .filter((s) => !have.has(s.id))
          .map((s) => ({
            ...blankSearch(s.id, s.query, Math.max(0, s.at)),
            doneAt: typeof s.ms === "number" ? Math.min(total, s.at + s.ms) : null,
            outcome: s.outcome ?? null,
            cached: s.cached ?? false,
            count: typeof s.count === "number" ? s.count : null,
          }));
        if (missing.length) searches = [...searches, ...missing].sort((a, b) => a.id - b.id);
      }
      return {
        ...next,
        status: e.status,
        searches,
        totalMs: total,
        marks: { ...next.marks, endAt: total },
        sources: t ? t.tracks : next.sources,
        rounds: t && typeof t.rounds === "number" ? t.rounds : next.rounds,
        searchCount: t && typeof t.searchCount === "number" ? Math.max(t.searchCount, searches.length) : searches.length,
      };
    }
  }
}

function blankSearch(id: number, query: string, at: number): LoggedSearch {
  return { id, query, at, doneAt: null, outcome: null, cached: false, count: null };
}

// ── derived ──

// the latest point anything was drawn at
export function lastMarkAt(log: RunLog): number {
  let t = 0;
  const m = log.marks;
  for (const v of [m.seedAt, m.curateAt, m.firstWriteAt, m.checkAt, m.endAt]) if (v !== null && v > t) t = v;
  for (const s of log.searches) {
    if (s.at > t) t = s.at;
    if (s.doneAt !== null && s.doneAt > t) t = s.doneAt;
  }
  for (const w of log.writes) if (w.at > t) t = w.at;
  for (const c of log.checks) if (c.at > t) t = c.at;
  return t;
}

// The live "now" on the run's timeline: clientElapsed − skew, never left of
// a mark already drawn. Frozen at the total once the run has ended.
export function liveNow(log: RunLog, clientElapsedMs: number): number {
  if (log.totalMs !== null) return log.totalMs;
  return Math.max(0, clientElapsedMs - log.skew, lastMarkAt(log));
}

// the run's end, or the latest mark while it is still going
const endOf = (log: RunLog, now?: number) => log.totalMs ?? Math.max(now ?? 0, lastMarkAt(log));

// The four phase boundaries, each clamped into the run and never before the
// one ahead of it, so no phase is negative and they tile the total:
//   seed      0 → curating (a run that read a playlist; else 0)
//   searching → the first song written
//   writing   → the Spotify checks begin
//   checking  → the end (the last check plus the moment the card took to
//               arrive — so the phases sum to the total exactly; this is the
//               one figure the Check lane, the readout and its line all print)
export function phaseMs(log: RunLog, now?: number) {
  const end = endOf(log, now);
  const c = (t: number | null) => (t === null ? null : Math.min(end, Math.max(0, t)));
  const m = log.marks;
  const seedEnd = m.seedAt !== null ? (c(m.curateAt) ?? c(m.firstWriteAt) ?? c(m.checkAt) ?? end) : 0;
  const writeStart = Math.max(seedEnd, c(m.firstWriteAt) ?? c(m.checkAt) ?? end);
  const checkStart = Math.max(writeStart, c(m.checkAt) ?? end);
  return {
    seed: seedEnd,
    searching: writeStart - seedEnd,
    writing: checkStart - writeStart,
    checking: end - checkStart,
    total: end,
  };
}

// Tenths of a second per phase, by largest remainder, so the parts printed
// add up to the total printed ("19.8 + 5.5 + 0.1 = 25.4", never 25.3).
export function phaseTenths(log: RunLog): {
  seed: number;
  searching: number;
  writing: number;
  checking: number;
  total: number;
} {
  const p = phaseMs(log);
  const [seed, searching, writing, checking] = largestRemainder([p.seed, p.searching, p.writing, p.checking], 100);
  return { seed: seed!, searching: searching!, writing: writing!, checking: checking!, total: Math.round(p.total / 100) };
}

// parts (ms) in whole `unit`s whose sum is the rounded sum
export function largestRemainder(parts: number[], unit: number): number[] {
  const sum = parts.reduce((a, b) => a + b, 0);
  const target = Math.round(sum / unit);
  const exact = parts.map((ms) => ms / unit);
  const out = exact.map((x) => Math.floor(x));
  let left = target - out.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => ({ i, frac: x - Math.floor(x) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    out[i]! += 1;
    left--;
  }
  return out;
}

// "25.4s", "<0.1s", "0s", "1:04.2". In tenths: pass tenths × 100 to print a
// phaseTenths figure exactly.
export function formatSeconds(ms: number): string {
  if (ms <= 0) return "0s";
  const tenths = Math.round(ms / 100);
  if (tenths === 0) return "<0.1s";
  if (tenths < 600) return `${(tenths / 10).toFixed(1)}s`;
  const m = Math.floor(tenths / 600);
  const rest = (tenths % 600) / 10;
  return `${m}:${rest < 10 ? "0" : ""}${rest.toFixed(1)}`;
}

// the live clock: "0:12"
export function formatClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// ── the trace's geometry (RunTrace.tsx draws exactly this) ──

export const TRACE = {
  width: 420,
  height: 136,
  x0: 64,
  x1: 412,
  plotPx: 348,
  labelX: 52,
  lanes: { search: [0, 40], write: [40, 72], check: [72, 104] } as const,
  axisY: 104,
  tickLabelY: 124,
};

// Live: the smallest of these that holds now × 1.1 (min 20s), so the chart
// starts scaled and re-scales a handful of times, not every second.
// Record/halted: the run's own total, so the run fills the plot.
const DOMAINS = [20, 30, 45, 60, 90, 120, 180, 240, 300];
export function domainFor(ms: number, done: boolean): number {
  if (done) return Math.max(1000, ms);
  const want = Math.max(20000, ms * 1.1);
  for (const d of DOMAINS) if (d * 1000 >= want) return d * 1000;
  return Math.ceil(want / 60000) * 60000;
}

// The labelled ticks, in ms: the smallest step that gives ≤ 6 of them.
const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300];
export function ticksFor(domainMs: number, plotPx: number): number[] {
  // never closer than ~44px apart, whatever the plot's width
  const maxTicks = Math.max(2, Math.min(6, Math.floor(plotPx / 44) + 1));
  let step = STEPS[STEPS.length - 1]! * 1000;
  for (const s of STEPS) {
    if (Math.floor(domainMs / (s * 1000)) + 1 <= maxTicks) {
      step = s * 1000;
      break;
    }
  }
  const out: number[] = [];
  for (let t = 0; t <= domainMs + 1e-6; t += step) out.push(t);
  return out;
}

export function tickLabel(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
}

export type MarkStyle = "filled" | "outline" | "dashed";

export interface TraceLayout {
  domain: number;
  x: (t: number) => number;
  ticks: { t: number; x: number; label: string | null }[];
  // record/halted: the total at the axis's end, right-anchored
  totalLabel: { x: number; text: string } | null;
  nowX: number | null; // live only
  washes: { lane: "search" | "write" | "check"; x: number; w: number }[];
  seedHatch: { x: number; w: number } | null;
  searchMarks: { id: number; x: number; style: MarkStyle; sep: boolean }[];
  waiting: { count: number; x: number; anchor: "start" | "end" } | null;
  writeMarks: { index: number; x: number }[];
  checks:
    | { mode: "ticks"; marks: { index: number; x: number; resolved: boolean }[] }
    | { mode: "bundle"; x: number; w: number; label: string; labelX: number; anchor: "start" | "end" }
    | null;
  end: { x: number; kind: "stopped" | "failed" } | null;
  noSearches: boolean; // a refine whose server reported no searches
}

// 14px Space Grotesk, an average glyph: enough to keep a direct label off
// the gutter and inside the plot
const CHAR_PX = 7.4;
export const textPx = (s: string) => s.length * CHAR_PX;

export function markStyle(s: Pick<LoggedSearch, "outcome" | "cached">): MarkStyle {
  if (s.outcome && s.outcome !== "results") return "dashed";
  return s.cached ? "outline" : "filled";
}

// what the check bundle says, with its one duration (phaseTenths.checking)
export function checkSummary(log: RunLog): string {
  const n = log.checks.length;
  const t = phaseTenths(log);
  const missed = log.checks.filter((c) => !c.resolved).length;
  return `${n} checked in ${formatSeconds(t.checking * 100)}${missed ? ` · ${missed} unverified` : ""}`;
}

export function layoutTrace(log: RunLog, nowMs: number, plotPx: number = TRACE.plotPx): TraceLayout {
  const ended = log.status !== "running";
  const now = ended ? (log.totalMs ?? lastMarkAt(log)) : Math.max(nowMs, lastMarkAt(log));
  const domain = domainFor(now, ended);
  const x0 = TRACE.x0;
  const x1 = x0 + plotPx;
  const x = (t: number) => x0 + (Math.min(Math.max(t, 0), domain) / domain) * plotPx;
  const m = log.marks;

  // axis
  let ticks = ticksFor(domain, plotPx).map((t) => ({ t, x: x(t), label: tickLabel(t) as string | null }));
  let totalLabel: TraceLayout["totalLabel"] = null;
  if (ended && log.totalMs !== null) {
    totalLabel = { x: x1, text: formatSeconds(phaseTenths(log).total * 100) };
    // a tick label within 40px of the total is dropped (its gridline stays)
    ticks = ticks.map((k) => (x1 - k.x < 40 ? { ...k, label: null } : k));
  }

  // phase washes
  const washes: TraceLayout["washes"] = [];
  const span = (lane: "search" | "write" | "check", a: number | null, b: number) => {
    if (a === null) return;
    const xa = x(a);
    const w = Math.max(0, x(b) - xa);
    if (w > 0) washes.push({ lane, x: xa, w });
  };
  const searchFrom = m.seedAt ?? m.curateAt ?? 0;
  const searchTo = m.firstWriteAt ?? m.checkAt ?? now;
  span("search", searchFrom, searchTo);
  span("write", m.firstWriteAt, m.checkAt ?? now);
  span("check", m.checkAt, now);
  const seedHatch =
    m.seedAt !== null ? { x: x(m.seedAt), w: Math.max(0, x(m.curateAt ?? searchTo) - x(m.seedAt)) } : null;

  // search ticks at their answer time, in time order; a tick touching the one
  // before it gets a 1px gap so a burst reads as several marks
  const answered = log.searches
    .filter((s) => s.doneAt !== null)
    .sort((a, b) => a.doneAt! - b.doneAt! || a.id - b.id);
  let prev = -Infinity;
  const searchMarks = answered.map((s) => {
    const sx = x(s.doneAt!);
    const mark = { id: s.id, x: sx, style: markStyle(s), sep: sx - prev < 4 };
    prev = sx;
    return mark;
  });

  // asked, not answered: no mark (no answer time), a direct label instead
  const pending = ended ? 0 : log.searches.filter((s) => s.doneAt === null).length;
  let waiting: TraceLayout["waiting"] = null;
  if (pending > 0) {
    const nx = x(now);
    const text = `+${pending} waiting`;
    waiting = nx + 8 + textPx(text) > x1 ? { count: pending, x: nx - 8, anchor: "end" } : { count: pending, x: nx + 8, anchor: "start" };
  }

  const writeMarks = log.writes.map((w) => ({ index: w.index, x: x(w.at) }));

  // checks: ticks when there is room for them, else one bundle with a label
  let checks: TraceLayout["checks"] = null;
  if (log.checks.length) {
    const start = m.checkAt ?? Math.min(...log.checks.map((c) => c.at));
    const last = Math.max(...log.checks.map((c) => c.at));
    const truePx = x(last) - x(start);
    if (truePx >= log.checks.length * 4) {
      checks = {
        mode: "ticks",
        marks: log.checks.map((c) => ({ index: c.index, x: x(c.at), resolved: c.resolved })),
      };
    } else {
      const bx = x(start);
      const w = Math.max(4, truePx);
      const label = checkSummary(log);
      const left = bx - 8;
      checks =
        left - textPx(label) < x0
          ? { mode: "bundle", x: bx, w, label, labelX: bx + w + 8, anchor: "start" }
          : { mode: "bundle", x: bx, w, label, labelX: left, anchor: "end" };
    }
  }

  const end =
    log.status === "stopped" || log.status === "failed"
      ? { x: x(log.totalMs ?? now), kind: log.status }
      : null;

  return {
    domain,
    x,
    ticks,
    totalLabel,
    nowX: ended ? null : x(now),
    washes,
    seedHatch,
    searchMarks,
    waiting,
    writeMarks,
    checks,
    end,
    noSearches: log.kind !== "make" && log.searches.length === 0 && (ended || log.marks.firstWriteAt !== null),
  };
}

// When each keyboard stop happens: a search when it was answered, a write
// when written, the checks as one stop
export function eventTime(log: RunLog, ref: TraceEventRef): number {
  if (ref.lane === "search") return log.searches.find((s) => s.id === ref.id)?.doneAt ?? 0;
  if (ref.lane === "write") return log.writes.find((w) => w.index === ref.index)?.at ?? 0;
  return log.marks.checkAt ?? Math.min(...log.checks.map((c) => c.at));
}

const LANE_ORDER = { search: 0, write: 1, check: 2 } as const;

// The chart's keyboard order: chronological by drawn time, ties Search <
// Write < Check, then id/index. Unanswered searches are not stops.
export function eventOrder(log: RunLog): TraceEventRef[] {
  const refs: { ref: TraceEventRef; t: number; k: number }[] = [];
  for (const s of log.searches)
    if (s.doneAt !== null) refs.push({ ref: { lane: "search", id: s.id }, t: s.doneAt, k: s.id });
  for (const w of log.writes) refs.push({ ref: { lane: "write", index: w.index }, t: w.at, k: w.index });
  if (log.checks.length) refs.push({ ref: { lane: "check" }, t: eventTime(log, { lane: "check" }), k: 0 });
  refs.sort((a, b) => a.t - b.t || LANE_ORDER[a.ref.lane] - LANE_ORDER[b.ref.lane] || a.k - b.k);
  return refs.map((r) => r.ref);
}

// ── provenance (where each song came from) ──

// case- and diacritic-folded words, "&" read as "and", punctuation dropped
// (an apostrophe joins: "D'Angelo" is "dangelo")
export function foldWords(s: string): string[] {
  return s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

// Does the query name the artist? The artist's first word of ≥3 letters that
// isn't "the", as a whole word of the query.
export function mentions(artist: string, query: string): boolean {
  const word = foldWords(artist).find((w) => w.length >= 3 && w !== "the");
  if (!word) return false;
  return foldWords(query).includes(word);
}

const quote = (q: string) => `“${q}”`;

// the line for one song of one run's sources; null when nothing can be claimed
export function sourceLine(log: RunLog, index: number): Provenance | null {
  if (!log.sources) return null;
  const src = log.sources.find((s) => s.index === index);
  if (!src) return null;
  const write = log.writes.find((w) => w.index === index);
  switch (src.source) {
    case "search": {
      const ids = [...src.from].sort((a, b) => a - b);
      const first = log.searches.find((s) => s.id === ids[0]);
      if (!first || !first.query) return null;
      const artist = write?.artist ?? "";
      let line = mentions(artist, first.query)
        ? `searched by name: ${quote(first.query)}`
        : `not searched by name — it came up in the results for ${quote(first.query)}`;
      const more = ids.length - 1;
      if (more > 0) line += ` (and ${more} more ${more === 1 ? "search" : "searches"})`;
      return { line, searchIds: ids, take: log.take };
    }
    case "earlier":
      return {
        line:
          log.kind === "make"
            ? "from search results the curator had already seen"
            : "from search results the curator saw in an earlier take",
        searchIds: [],
        take: log.take,
      };
    case "no-ref":
      return { line: "not from a search — the curator named it from memory", searchIds: [], take: log.take };
    case "unmatched": {
      const resolved = log.checks.find((c) => c.index === index)?.resolved === true;
      return {
        line: resolved
          ? "the search result it quoted didn't match — Spotify found the song separately"
          : "the search result it quoted didn't match, and Spotify couldn't confirm the song",
        searchIds: [],
        take: log.take,
      };
    }
  }
}

// Where the song now keyed `key` came from: the newest take that wrote it
// (a refine's sources cover only its changed rows; older rows fall through
// to the take that wrote them). `artist` is the card's, used when the log's
// own write is missing.
export function provenanceOf(logs: RunLog[], key: string, artist: string): Provenance | null {
  for (let i = logs.length - 1; i >= 0; i--) {
    const log = logs[i]!;
    const index = log.trackKeys.indexOf(key);
    if (index === -1) continue;
    const wrote = log.kind === "make" ? true : log.changed.includes(index);
    if (!wrote) continue;
    const withArtist =
      log.writes.some((w) => w.index === index) || !artist
        ? log
        : { ...log, writes: [...log.writes, { index, artist, title: "", at: 0 }] };
    return sourceLine(withArtist, index);
  }
  return null;
}

// The card positions (0-based write indexes) each search produced, from the
// run's sources; empty until `done` supplies them
export function yieldsOf(log: RunLog, id: number): number[] {
  if (!log.sources) return [];
  return log.sources
    .filter((s) => s.source === "search" && s.from.includes(id))
    .map((s) => s.index)
    .sort((a, b) => a - b);
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const songNumber = (index: number) => String(index + 1).padStart(2, "0");
export const songName = (w: { artist: string; title: string }) => `${w.artist} — ${displayTitle(w.title, w.artist)}`;

// Where the run's time went, as one sentence the reader can add up:
// "Searching 19.8s · writing 5.5s · checking 0.1s = 25.4s"
export function phaseSentence(log: RunLog): string {
  const t = phaseTenths(log);
  const parts: string[] = [];
  if (t.seed > 0) parts.push(`reading your playlist ${formatSeconds(t.seed * 100)}`);
  parts.push(`searching ${formatSeconds(t.searching * 100)}`);
  parts.push(`${log.kind === "make" ? "writing" : "rewriting"} ${formatSeconds(t.writing * 100)}`);
  parts.push(`checking ${formatSeconds(t.checking * 100)}`);
  return `${cap(parts.join(" · "))} = ${formatSeconds(t.total * 100)}`;
}

// "7 searches in 3 model rounds"
export function searchSentence(log: RunLog): string {
  const n = log.searchCount;
  const searches = n === 0 ? "No searches" : `${n} ${n === 1 ? "search" : "searches"}`;
  return log.rounds ? `${searches} in ${log.rounds} model ${log.rounds === 1 ? "round" : "rounds"}` : searches;
}

// A run's two default readout lines (enhance-never-gate: the chart's one text
// window says the run's story with nothing hovered). `finishing`: `done`
// arrived and the card is putting its ✓ marks down one at a time.
export function defaultReadout(log: RunLog, opts: { finishing?: boolean } = {}): [string, string] {
  const t = phaseTenths(log);
  if (opts.finishing && log.checks.length) {
    const n = log.checks.length;
    return [
      `Spotify answered all ${n} in ${formatSeconds(t.checking * 100)}.`,
      "The card shows the results one at a time.",
    ];
  }
  if (log.status === "running") {
    const latest = latestEvent(log);
    if (latest) return [latest, ""];
    if (log.marks.seedAt !== null && log.marks.curateAt === null) return ["Reading your playlist…", ""];
    return [log.kind === "make" ? "Waiting for the curator's first search…" : "Waiting for the curator…", ""];
  }
  if (log.status === "stopped" || log.status === "failed") {
    const w = log.writes.length;
    const checked = log.checks.length;
    const what =
      log.kind !== "make"
        ? "the card is unchanged"
        : w === 0
          ? "no songs written"
          : `${w} of 8 written, ${checked ? `${checked} checked` : "nothing checked"}`;
    return [`${log.status === "stopped" ? "Stopped" : "Failed"} at ${formatSeconds(t.total * 100)} — ${what}`, ""];
  }
  return [phaseSentence(log), searchSentence(log)];
}

// "Latest: …": the newest answered event on the timeline
function latestEvent(log: RunLog): string | null {
  let best: { t: number; text: string } | null = null;
  for (const s of log.searches) {
    if (s.doneAt === null) continue;
    if (!best || s.doneAt >= best.t)
      best = { t: s.doneAt, text: `Latest: search ${s.id} · ${quote(s.query)} · answered at ${formatSeconds(s.doneAt)}` };
  }
  for (const w of log.writes) {
    if (!best || w.at >= best.t)
      best = {
        t: w.at,
        text: `Latest: ${log.kind === "make" ? "wrote" : "rewrote"} ${songNumber(w.index)} ${songName(w)} at ${formatSeconds(w.at)}`,
      };
  }
  if (log.checks.length) {
    const t = Math.max(...log.checks.map((c) => c.at));
    if (!best || t >= best.t) best = { t, text: `Latest: ${log.checks.length} checked on Spotify` };
  }
  return best?.text ?? null;
}
