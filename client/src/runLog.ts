// One run, as it was observed (2026-11-29): every model call, every search
// the curator asked and when Spotify ran it, each song written, each check,
// and how the run ended, all on ONE timeline. The run panel (RunPanel.tsx)
// shows it live while the curator works and keeps it as the record beside
// the card.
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
// 2026-11-29, second pass: a review panel found the old chart untrue — its
// "Searching 42.2s" band was mostly the MODEL thinking, over one search tick.
// The server now times each model call (`round` / `rounded`, `trace.calls`)
// and each search's wait for a slot and its call (`waitMs` / `callMs`), so
// the log keeps them. Since the step-list redesign (2026-11-29, runSteps.ts)
// the open panel reads them as one row per thing the curator did; the old
// three-lane chart and its geometry are gone. Every new field is optional: a
// log stored before it, or one fed by an older server, simply has no model
// calls — nothing is guessed.
//
// Pure: no React, no DOM, no clock. Unit-tested in server/test/runLog.test.ts.

import type { RunFailureCode, SearchOutcome, TrackSource, RunTrace } from "./types.ts";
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
  // the wait for one of the two search slots, and the call itself (Spotify,
  // or a ~0 cache read); absent from older servers and stored logs
  waitMs?: number | null;
  callMs?: number | null;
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
// One model call: `at` when it left, `doneAt` when its whole answer was in
// (null while it runs, or when it never came back). `searches` it asked
// for, `committed` it delivered a card (the check may still send it back),
// `failed` it threw.
export interface LoggedCall {
  n: number;
  at: number;
  doneAt: number | null;
  searches?: number;
  committed?: boolean;
  failed?: boolean;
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
  // 2026-11-29 (second pass), all optional for the same reason:
  calls?: LoggedCall[]; // every model call, by n; absent → no model lane
  // the server's summed Spotify search calls (non-cached only) at `done`
  spotify?: { searchLiveCallMs: number | null } | null;
  // why a failed run ended (the error's `code`): "deadline" reads "Timed out"
  cause?: RunFailureCode | null;
}

// `ms`/`waitMs`/`callMs` on searched and `rounds` on checking are additions
// to the first published contract; `round`/`rounded` are the model's calls.
export type RunLogEvent =
  | { type: "seeding"; at?: number; arrival: number }
  | { type: "curating"; at?: number; arrival: number }
  | { type: "round"; n: number; at: number; arrival: number }
  | {
      type: "rounded";
      n: number;
      at: number;
      ms?: number;
      searches?: number;
      committed?: boolean;
      failed?: boolean;
      arrival: number;
    }
  | { type: "search"; id?: number; query: string; at?: number; arrival: number }
  | {
      type: "searched";
      id: number;
      outcome: SearchOutcome;
      cached: boolean;
      count?: number;
      ms?: number;
      waitMs?: number;
      callMs?: number;
      at: number;
      arrival: number;
    }
  | { type: "write"; index: number; artist: string; title: string; at?: number; arrival: number }
  | { type: "checking"; at?: number; rounds?: number; arrival: number } // "curated" / "adjusted"
  | { type: "check"; index: number; resolved: boolean; at?: number; arrival: number }
  | {
      type: "end";
      status: "done" | "stopped" | "failed";
      trace?: RunTrace | null;
      cause?: RunFailureCode | null;
      arrival: number;
    }
  | { type: "keys"; keys: string[] }; // trackId per index, on card arrival

// The four stream events both runs share (generate and adjust), as log
// events: one mapping, so the two hooks can't drift apart. null for any
// other event name, or a payload without the fields the log needs.
export function streamLogEvent(event: string, data: unknown, arrival: number): RunLogEvent | null {
  const d = (data ?? {}) as Record<string, unknown>;
  const n = fin(d.n);
  const at = fin(d.at);
  if (event === "round") return n !== null && at !== null ? { type: "round", n, at, arrival } : null;
  if (event === "rounded") {
    if (n === null || at === null) return null;
    return {
      type: "rounded",
      n,
      at,
      ...(fin(d.ms) !== null ? { ms: fin(d.ms)! } : {}),
      ...(fin(d.searches) !== null ? { searches: fin(d.searches)! } : {}),
      ...(d.committed === true ? { committed: true } : {}),
      ...(d.failed === true ? { failed: true } : {}),
      arrival,
    };
  }
  if (event === "search") {
    if (typeof d.query !== "string") return null;
    return {
      type: "search",
      query: d.query,
      ...(fin(d.id) !== null ? { id: fin(d.id)! } : {}),
      ...(at !== null ? { at } : {}),
      arrival,
    };
  }
  if (event === "searched") {
    const id = fin(d.id);
    if (id === null || at === null || typeof d.outcome !== "string") return null;
    return {
      type: "searched",
      id,
      outcome: d.outcome as SearchOutcome,
      cached: d.cached === true,
      ...(fin(d.count) !== null ? { count: fin(d.count)! } : {}),
      ...(fin(d.ms) !== null ? { ms: fin(d.ms)! } : {}),
      ...(fin(d.waitMs) !== null ? { waitMs: fin(d.waitMs)! } : {}),
      ...(fin(d.callMs) !== null ? { callMs: fin(d.callMs)! } : {}),
      at,
      arrival,
    };
  }
  return null;
}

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
    calls: [],
    spotify: null,
    cause: null,
  };
}

// ── safe numbers: nothing hostile reaches the screen (2026-11-29, T5: a
// replace's trace named a song with no index and the list printed "NaN") ──

// a finite number, or null
export function fin(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
// a card position: a whole number 0…63
const isIndex = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 64;
const isId = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1;

// The trace's sources, kept only where they make sense: a real card
// position, real search ids, a rank that is a place in its search's rows.
export function cleanSources(v: unknown): TrackSource[] | null {
  if (!Array.isArray(v)) return null;
  const KINDS = ["search", "earlier", "no-ref", "unmatched"];
  const out: TrackSource[] = [];
  for (const x of v) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, unknown>;
    if (!isIndex(o.index) || !KINDS.includes(o.source as string)) continue;
    if (out.some((s) => s.index === o.index)) continue;
    const from = Array.isArray(o.from) ? [...new Set(o.from.filter(isId))].sort((a, b) => a - b) : [];
    const hits = Array.isArray(o.hits)
      ? o.hits
          .filter((h): h is { id: number; rank: number; of: number } => {
            const r = h as Record<string, unknown> | null;
            return !!r && isId(r.id) && isId(r.rank) && isId(r.of) && (r.rank as number) <= (r.of as number);
          })
          .map((h) => ({ id: h.id, rank: h.rank, of: h.of }))
      : undefined;
    out.push({
      index: o.index,
      source: o.source as TrackSource["source"],
      from: o.source === "search" ? from : [],
      ...(hits && hits.length && o.source === "search" ? { hits } : {}),
    });
  }
  return out;
}

// ── the reducer ──

const shift = (t: number | null, by: number) => (t === null ? null : Math.max(0, t - by));
const byN = (a: LoggedCall, b: LoggedCall) => a.n - b.n;
const byId = (a: LoggedSearch, b: LoggedSearch) => a.id - b.id;
export const callsOf = (log: RunLog): LoggedCall[] => log.calls ?? [];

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
      writes: log.writes.map((w) => ({ ...w, at: Math.max(0, w.at - d) })),
      checks: log.checks.map((c) => ({ ...c, at: Math.max(0, c.at - d) })),
    };
  }
  return d < log.skew ? { ...log, skew: d } : log;
}

// where an event lands on the run's timeline
function place(log: RunLog, e: { at?: number; arrival: number }): number {
  const at = fin(e.at);
  return at !== null ? Math.max(0, at) : Math.max(0, (fin(e.arrival) ?? 0) - log.skew);
}

export function runLogReducer(log: RunLog, e: RunLogEvent): RunLog {
  if (e.type === "keys") return { ...log, trackKeys: [...e.keys] };
  // a finished run is a record: nothing after its end rewrites it
  if (log.status !== "running") return log;
  let next = log;
  if ("at" in e && fin(e.at) !== null && "arrival" in e && fin(e.arrival) !== null)
    next = withSkew(next, e.arrival, e.at as number);
  switch (e.type) {
    case "seeding":
      if (next.marks.seedAt !== null) return next;
      return { ...next, marks: { ...next.marks, seedAt: place(next, e) } };
    case "curating":
      if (next.marks.curateAt !== null) return next;
      return { ...next, marks: { ...next.marks, curateAt: place(next, e) } };
    case "round": {
      if (!isId(e.n)) return next;
      const at = place(next, e);
      const calls = callsOf(next);
      const known = calls.some((c) => c.n === e.n);
      const list = known
        ? calls.map((c) => (c.n === e.n ? { ...c, at: Math.min(c.at, at) } : c))
        : [...calls, { n: e.n, at, doneAt: null }].sort(byN);
      return { ...next, calls: list, rounds: Math.max(next.rounds ?? 0, list.length) };
    }
    case "rounded": {
      if (!isId(e.n)) return next;
      const doneAt = place(next, e);
      const answer: Partial<LoggedCall> = { doneAt };
      if (fin(e.searches) !== null) answer.searches = e.searches;
      if (e.committed === true) answer.committed = true;
      if (e.failed === true) answer.failed = true;
      const calls = callsOf(next);
      const known = calls.some((c) => c.n === e.n);
      const list = known
        ? calls.map((c) => (c.n === e.n ? { ...c, ...answer } : c))
        : // answered before its start was seen: it left `ms` before
          [...calls, { n: e.n, at: Math.max(0, doneAt - Math.max(0, fin(e.ms) ?? 0)), doneAt, ...answer }].sort(byN);
      return { ...next, calls: list, rounds: Math.max(next.rounds ?? 0, list.length) };
    }
    case "search": {
      const query = (e.query ?? "").trim();
      const at = place(next, e);
      if (isId(e.id)) {
        // duplicates are KEPT when ids are present: each was its own call
        const known = next.searches.find((s) => s.id === e.id);
        const searches = known
          ? next.searches.map((s) => (s.id === e.id ? { ...s, query: query || s.query, at: Math.min(s.at, at) } : s))
          : [...next.searches, blankSearch(e.id, query, at)].sort(byId);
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
      if (!isId(e.id)) return next;
      const doneAt = place(next, e);
      const answer = {
        doneAt,
        outcome: e.outcome,
        cached: e.cached === true,
        count: fin(e.count),
        waitMs: nonNeg(e.waitMs),
        callMs: nonNeg(e.callMs),
      };
      const known = next.searches.some((s) => s.id === e.id);
      const searches = known
        ? next.searches.map((s) => (s.id === e.id ? { ...s, ...answer } : s))
        : // answered before it was asked (out of order): its ask is the answer
          // minus its duration, when the server said how long it took
          [...next.searches, { ...blankSearch(e.id, "", Math.max(0, doneAt - (nonNeg(e.ms) ?? 0))), ...answer }].sort(
            byId
          );
      return { ...next, searches, searchCount: Math.max(next.searchCount, searches.length) };
    }
    case "write": {
      if (!isIndex(e.index)) return next;
      const at = place(next, e);
      const w = { index: e.index, artist: e.artist ?? "", title: e.title ?? "", at };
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
      const rounds = fin(e.rounds) !== null ? Math.max(e.rounds!, next.rounds ?? 0) : next.rounds;
      if (next.marks.checkAt !== null) return { ...next, rounds };
      return { ...next, rounds, marks: { ...next.marks, checkAt: place(next, e) } };
    }
    case "check": {
      if (!isIndex(e.index)) return next;
      const c = { index: e.index, resolved: e.resolved === true, at: place(next, e) };
      return { ...next, checks: [...next.checks.filter((x) => x.index !== e.index), c] };
    }
    case "end": {
      // one source for the end: the same "now" the clock was reading the
      // instant done / stop / error arrived, never left of a drawn mark
      const total = Math.max(lastMarkAt(next), (fin(e.arrival) ?? 0) - next.skew, 0);
      const t = e.trace ?? null;
      let searches = next.searches;
      let calls = callsOf(next);
      let spotify = next.spotify ?? null;
      if (t) {
        // the trace fills what the stream never reported (it was cut, or an
        // older client dropped fields): missing searches, and the wait and
        // call times of the ones it did. Never overwrites what arrived live.
        const traced = Array.isArray(t.searches) ? t.searches : [];
        const have = new Set(searches.map((s) => s.id));
        searches = searches.map((s) => {
          const ts = traced.find((x) => x?.id === s.id);
          if (!ts) return s;
          const ms = nonNeg(ts.ms);
          const at = fin(ts.at);
          return {
            ...s,
            doneAt: s.doneAt ?? (ms !== null && at !== null ? Math.min(total, at + ms) : null),
            outcome: s.outcome ?? ts.outcome ?? null,
            cached: s.outcome ? s.cached : ts.cached === true,
            count: s.count ?? fin(ts.count),
            waitMs: s.waitMs ?? nonNeg(ts.waitMs),
            callMs: s.callMs ?? nonNeg(ts.callMs),
          };
        });
        const missing = traced
          .filter((s) => s && isId(s.id) && fin(s.at) !== null && !have.has(s.id))
          .map((s) => {
            const ms = nonNeg(s.ms);
            return {
              ...blankSearch(s.id, typeof s.query === "string" ? s.query : "", Math.max(0, s.at)),
              doneAt: ms !== null ? Math.min(total, s.at + ms) : null,
              outcome: s.outcome ?? null,
              cached: s.cached === true,
              count: fin(s.count),
              waitMs: nonNeg(s.waitMs),
              callMs: nonNeg(s.callMs),
            };
          });
        if (missing.length) searches = [...searches, ...missing].sort(byId);
        if (Array.isArray(t.calls)) {
          for (const tc of t.calls) {
            if (!tc || !isId(tc.n) || fin(tc.at) === null) continue;
            const ms = nonNeg(tc.ms);
            const doneAt = ms !== null ? Math.min(total, tc.at + ms) : null;
            const extra: Partial<LoggedCall> = {};
            if (fin(tc.searches) !== null) extra.searches = tc.searches;
            if (tc.committed === true) extra.committed = true;
            if (tc.failed === true) extra.failed = true;
            const known = calls.find((c) => c.n === tc.n);
            calls = known
              ? calls.map((c) => (c.n === tc.n ? { ...extra, ...c, doneAt: c.doneAt ?? doneAt } : c))
              : [...calls, { n: tc.n, at: Math.max(0, tc.at), doneAt, ...extra }].sort(byN);
          }
        }
        const live = nonNeg(t.searchLiveCallMs);
        if (live !== null) spotify = { searchLiveCallMs: live };
      }
      const sources = creditSources(t ? cleanSources(t.tracks) : next.sources, searches, next.writes);
      return {
        ...next,
        status: e.status,
        searches,
        calls,
        spotify,
        cause: e.status === "failed" ? (e.cause ?? null) : null,
        totalMs: total,
        marks: { ...next.marks, endAt: total },
        sources,
        rounds: t && isId(t.rounds) ? Math.max(t.rounds, calls.length) : (next.rounds ?? (calls.length || null)),
        searchCount: t && fin(t.searchCount) !== null ? Math.max(t.searchCount, searches.length) : searches.length,
      };
    }
  }
}

function nonNeg(v: unknown): number | null {
  const n = fin(v);
  return n === null ? null : Math.max(0, n);
}

function blankSearch(id: number, query: string, at: number): LoggedSearch {
  return { id, query, at, doneAt: null, outcome: null, cached: false, count: null };
}

// ── derived ──

// the latest point anything was drawn at
export function lastMarkAt(log: RunLog): number {
  let t = 0;
  const m = log.marks;
  const see = (v: number | null | undefined) => {
    if (typeof v === "number" && Number.isFinite(v) && v > t) t = v;
  };
  for (const v of [m.seedAt, m.curateAt, m.firstWriteAt, m.checkAt, m.endAt]) see(v);
  for (const s of log.searches) {
    see(s.at);
    see(s.doneAt);
  }
  for (const c of callsOf(log)) {
    see(c.at);
    see(c.doneAt);
  }
  for (const w of log.writes) see(w.at);
  for (const c of log.checks) see(c.at);
  return t;
}

// The live "now" on the run's timeline: clientElapsed − skew, never left of
// a mark already drawn. Frozen at the total once the run has ended.
export function liveNow(log: RunLog, clientElapsedMs: number): number {
  if (log.totalMs !== null) return log.totalMs;
  return Math.max(0, (fin(clientElapsedMs) ?? 0) - log.skew, lastMarkAt(log));
}

// the run's end, or the latest mark (or now) while it is still going
export const endOf = (log: RunLog, now?: number) => log.totalMs ?? Math.max(fin(now) ?? 0, lastMarkAt(log));

// a model call's end on the chart: its answer, or the run's end / now
const callEnd = (c: LoggedCall, end: number) => (c.doneAt === null ? end : Math.min(end, c.doneAt));

// The model's time: its calls added up. They run one after another, so the
// sum is time the run spent waiting on the model. null: no calls reported.
export function modelMs(log: RunLog, now?: number): number | null {
  const calls = callsOf(log);
  if (!calls.length) return null;
  const end = endOf(log, now);
  return calls.reduce((sum, c) => sum + Math.max(0, callEnd(c, end) - c.at), 0);
}

// The check's wall time: from the check starting to its last answer — the
// span the chart's check block draws, and the one figure printed for it.
export function checkSpan(log: RunLog): { start: number; end: number } | null {
  if (!log.checks.length) return null;
  const ats = log.checks.map((c) => c.at);
  const first = Math.min(...ats);
  const start = Math.min(log.marks.checkAt ?? first, first);
  return { start, end: Math.max(start, ...ats) };
}
export function checkMs(log: RunLog): number | null {
  const s = checkSpan(log);
  return s ? s.end - s.start : null;
}

// the model call in progress (live), or the one a halt cut off
export function openCall(log: RunLog): LoggedCall | null {
  const calls = callsOf(log);
  const last = calls[calls.length - 1];
  return last && last.doneAt === null ? last : null;
}

// Which model calls wrote the card: the ones that delivered it, or that
// songs were written during. An earlier delivery the check sent back is
// still a writing call; `sentBack` says so.
export function writingCalls(log: RunLog, now?: number): Set<number> {
  const end = endOf(log, now);
  const out = new Set<number>();
  for (const c of callsOf(log)) {
    if (c.committed) out.add(c.n);
    else if (log.writes.some((w) => w.at >= c.at - 1 && w.at <= callEnd(c, end) + 250)) out.add(c.n);
  }
  return out;
}

// searches a model call asked for: asked after it answered and before the
// next call left
export function searchesOfCall(log: RunLog, n: number): number[] {
  const calls = callsOf(log);
  const i = calls.findIndex((c) => c.n === n);
  const c = calls[i];
  if (!c || c.doneAt === null) return [];
  const from = c.doneAt - 50;
  const to = calls[i + 1]?.at ?? Infinity;
  return log.searches.filter((s) => s.at >= from && s.at < to).map((s) => s.id);
}

// ── formatting: every printed number goes through these, and none of them
// can print "NaN", "undefined", "null" or "Infinity" ──

// A duration. Under a second in milliseconds ("40 ms", "320 ms": a 0.04s
// check read "0s" — T4), then tenths ("22.8s"), then "1:04.2".
export function formatSeconds(ms: unknown): string {
  const v = fin(ms);
  if (v === null) return "—";
  const r = Math.round(Math.max(0, v));
  if (r < 1000) return `${r} ms`;
  return tenths(r);
}
// A moment on the run's timeline: always tenths ("0.0s", "4.9s", "1:04.2"),
// so a column of them lines up.
export function formatAt(ms: unknown): string {
  const v = fin(ms);
  if (v === null) return "—";
  return tenths(Math.max(0, v));
}
function tenths(ms: number): string {
  const t = Math.round(ms / 100);
  if (t < 600) return `${(t / 10).toFixed(1)}s`;
  const m = Math.floor(t / 600);
  const rest = (t % 600) / 10;
  return `${m}:${rest < 10 ? "0" : ""}${rest.toFixed(1)}`;
}

// the live clock: "0:12"
export function formatClock(ms: unknown): string {
  const s = Math.max(0, Math.floor((fin(ms) ?? 0) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
// "05"; "—" for anything that isn't a card position
export const songNumber = (index: unknown) => (isIndex(index) ? String(index + 1).padStart(2, "0") : "—");
export const songName = (w: { artist?: string; title?: string }) =>
  `${w.artist || "unknown artist"} — ${displayTitle(w.title || "untitled", w.artist || "")}`;

// ── the step list's shared axis (runSteps.ts) ──

// Live: the smallest of these that holds now × 1.1 (min 20s), so the chart
// starts scaled and re-scales a handful of times, not every second.
// Record/halted: the run's own total, so the run fills the plot.
const DOMAINS = [20, 30, 45, 60, 90, 120, 180, 240, 300];
export function domainFor(ms: number, done: boolean): number {
  const v = Math.max(0, fin(ms) ?? 0);
  if (done) return Math.max(1000, v);
  const want = Math.max(20000, v * 1.1);
  for (const d of DOMAINS) if (d * 1000 >= want) return d * 1000;
  return Math.ceil(want / 60000) * 60000;
}

// ── provenance (where each song came from) ──

// case- and diacritic-folded words, "&" read as "and", punctuation dropped
// (an apostrophe joins: "D'Angelo" is "dangelo")
export function foldWords(s: string): string[] {
  return (s ?? "")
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

// Does the query name the artist in full? The artist's folded words, less a
// leading "the", as a run of whole words in the query ("The xx" → "xx").
export function namesArtist(artist: string, query: string): boolean {
  let a = foldWords(artist);
  if (a.length > 1 && a[0] === "the") a = a.slice(1);
  if (!a.length) return false;
  const q = foldWords(query);
  for (let i = 0; i + a.length <= q.length; i++) if (a.every((w, k) => q[i + k] === w)) return true;
  return false;
}

// ONE search per song (2026-11-30, from a live run: "The xx — Intro" sat in
// the results of both "Tycho" and "The xx", so it carried a chip under both
// and read as a mistake). The trace's `from` lists every search whose
// results held the song; the server sends no separate citation, so:
//  1. `from` names exactly one search this run knows → that one (cited);
//  2. else, of those, the one whose query names the song's artist;
//  3. else the best rank in `hits` (no rank counts as worst); ties → the
//     earliest search.
// null: no search to credit ("Picked without a search").
export function creditOf(
  src: TrackSource,
  searches: { id: number; query: string }[],
  artist: string | null
): number | null {
  if (src.source !== "search" || !Array.isArray(src.from)) return null;
  const known = [...new Set(src.from)].filter((id) => searches.some((s) => s.id === id)).sort((a, b) => a - b);
  if (!known.length) return null;
  if (known.length === 1) return known[0]!;
  const naming = artist ? known.filter((id) => namesArtist(artist, searches.find((s) => s.id === id)?.query ?? "")) : [];
  const pool = naming.length ? naming : known;
  const rank = (id: number) => {
    const r = Array.isArray(src.hits) ? src.hits.find((h) => h?.id === id)?.rank : undefined;
    return typeof r === "number" && Number.isFinite(r) && r >= 1 ? r : Infinity;
  };
  return [...pool].sort((a, b) => rank(a) - rank(b) || a - b)[0]!;
}

// every source's `from` cut to its one credit (hits kept for that search
// only), so every reader — chips, "not used", the notes, the hover line,
// the linked highlight, the thread — credits each song to one search
export function creditSources(
  sources: TrackSource[] | null,
  searches: { id: number; query: string }[],
  writes: { index: number; artist: string }[]
): TrackSource[] | null {
  if (!Array.isArray(sources)) return sources;
  return sources.map((src) => {
    if (src.source !== "search") return src;
    const artist = writes.find((w) => w.index === src.index)?.artist ?? null;
    const id = creditOf(src, searches, typeof artist === "string" ? artist : null);
    // nothing this run searched held it: "Picked without a search"
    if (id === null) return { index: src.index, source: "no-ref" as const, from: [] };
    const hits = Array.isArray(src.hits) ? src.hits.filter((h) => h?.id === id) : undefined;
    return { index: src.index, source: "search" as const, from: [id], ...(hits && hits.length ? { hits } : {}) };
  });
}

const quote = (q: string) => `“${q}”`;

// The card positions (0-based) each search produced, from the run's sources;
// empty until `done` supplies them. Only positions this run wrote: a
// refine's trace names its changed rows, and nothing else is claimed.
export function yieldsOf(log: RunLog, id: number): number[] {
  if (!log.sources) return [];
  const wrote = (i: number) => log.kind === "make" || log.changed.includes(i) || log.writes.some((w) => w.index === i);
  return log.sources
    .filter((s) => s.source === "search" && isIndex(s.index) && wrote(s.index) && s.from.includes(id))
    .map((s) => s.index)
    .sort((a, b) => a - b);
}

// T12 (2026-11-29): a search for "Bruce Springsteen Born to Run" linked to a
// Steve Winwood song read as a mistake. The server now says where the song
// sat in that search's results, so the line states a fact about the results
// ("result 6 of 10 for …"), never that the search was for this song.
export function sourceLine(log: RunLog, index: number): Provenance | null {
  const p = sourceLineOf(log, index);
  if (!p) return null;
  // 2026-11-29: a song Spotify then couldn't confirm read as a link ("result
  // 6 of 10 for …") with nothing saying it never made it onto the playlist.
  // The "unmatched" wording already says what the check found.
  const src = log.sources?.find((s) => s.index === index);
  const unverified = log.checks.find((c) => c.index === index)?.resolved === false;
  if (unverified && src?.source !== "unmatched") return { ...p, line: `${p.line}${UNVERIFIED_CLAUSE}` };
  return p;
}
export const UNVERIFIED_CLAUSE = " · not on Spotify: it couldn't confirm this song";

function sourceLineOf(log: RunLog, index: number): Provenance | null {
  if (!log.sources || !isIndex(index)) return null;
  const src = log.sources.find((s) => s.index === index);
  if (!src) return null;
  const write = log.writes.find((w) => w.index === index);
  switch (src.source) {
    case "search": {
      const ids = [...src.from].sort((a, b) => a - b);
      const first = log.searches.find((s) => s.id === ids[0]);
      if (!first || !first.query) return null;
      const hit = src.hits?.find((h) => h.id === first.id);
      const place = hit ? `result ${hit.rank} of ${hit.of}` : null;
      const named = mentions(write?.artist ?? "", first.query);
      let line = named
        ? `searched by name: ${place ? `${place} for ` : ""}${quote(first.query)}`
        : place
          ? `${place} for ${quote(first.query)} — not searched by name`
          : `not searched by name — it came up in the results for ${quote(first.query)}`;
      const more = ids.length - 1;
      if (more > 0) line += ` (and ${plural(more, "more search", "more searches")})`;
      return { line, searchIds: ids, take: log.take };
    }
    case "earlier":
      return {
        line:
          log.kind === "make"
            ? "from search results it had already looked up"
            : "from search results it saw in an earlier take",
        searchIds: [],
        take: log.take,
      };
    case "no-ref":
      return { line: "picked without a search", searchIds: [], take: log.take };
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
  const found = writerOf(logs, key);
  if (!found) return null;
  const { log, index } = found;
  const withArtist =
    log.writes.some((w) => w.index === index) || !artist
      ? log
      : { ...log, writes: [...log.writes, { index, artist, title: "", at: 0 }] };
  return sourceLine(withArtist, index);
}

// The take that wrote the song now keyed `key`, and its place in that take
// (2026-11-29: shared with plainRun.ts's one-line "where it came from").
export function writerOf(logs: RunLog[], key: string): { log: RunLog; index: number } | null {
  if (!Array.isArray(logs) || typeof key !== "string") return null;
  for (let i = logs.length - 1; i >= 0; i--) {
    const log = logs[i];
    if (!log || !Array.isArray(log.trackKeys)) continue;
    const index = log.trackKeys.indexOf(key);
    if (index === -1) continue;
    const wrote = log.kind === "make" ? true : Array.isArray(log.changed) && log.changed.includes(index);
    if (!wrote) continue;
    return { log, index };
  }
  return null;
}

// how a halted run ended, in the words its spine and Notice use
export function endWord(log: Pick<RunLog, "status" | "cause">): string {
  if (log.status === "stopped") return "Stopped";
  if (log.status === "failed") return log.cause === "deadline" ? "Timed out" : "Failed";
  return "Finished";
}
