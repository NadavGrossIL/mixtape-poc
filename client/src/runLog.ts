// One run, as it was observed (2026-11-29): every model call, every search
// the curator asked and when Spotify ran it, each song written, each check,
// and how the run ended, all on ONE timeline. The run panel (RunPanel.tsx)
// draws it live while the curator works and keeps it as the record beside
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
// the log keeps them and the chart draws what really happened: the model's
// calls as bars, Spotify's calls where they ran, the songs as they were
// written. Every new field is optional: a log stored before it, or one fed
// by an older server, simply has no model lane — nothing is guessed.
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

export type TraceEventRef =
  | { lane: "model"; n: number }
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
      const sources = t ? cleanSources(t.tracks) : next.sources;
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

// Spotify's search time: its search requests added up (cache reads cost
// nothing and are left out). Two run at once, so this is time spent ON
// searches, which can exceed the wall time they covered. The server's own
// sum wins at `done` (it counts searches past the 64 the trace lists).
export function spotifySearchMs(log: RunLog): number | null {
  const server = log.spotify?.searchLiveCallMs;
  if (typeof server === "number" && Number.isFinite(server)) return server;
  const live = log.searches.filter((s) => !s.cached && typeof s.callMs === "number");
  return live.length ? live.reduce((sum, s) => sum + (s.callMs as number), 0) : null;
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
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
// "05"; "—" for anything that isn't a card position
export const songNumber = (index: unknown) => (isIndex(index) ? String(index + 1).padStart(2, "0") : "—");
export const songName = (w: { artist?: string; title?: string }) =>
  `${w.artist || "unknown artist"} — ${displayTitle(w.title || "untitled", w.artist || "")}`;

// ── the trace's geometry (RunTrace.tsx draws exactly this) ──
//
// Three lanes on one time axis, each the thing that did the work:
//   Model    one bar per model call, its real duration; the call that
//            wrote the card says so. A call still going is an open bar to
//            the now line; one a halt cut off ends at the stop marker.
//   Spotify  each search's call where it ran (two at a time, so two rows),
//            a thin lead-in for the wait for a slot, cache answers as
//            hollow squares, refusals as dashed ticks; the songs' check as
//            one block at the end; a seed playlist's reading hatched.
//   Songs    a tick per song written.
// No text in the plot except labels inside their own bar and a count beside
// a bundle where it is clear of every mark; everything else is the readout.

export const TRACE = {
  width: 420,
  height: 110,
  x0: 64,
  x1: 412,
  plotPx: 348,
  labelX: 56,
  lanes: { model: [0, 30], spotify: [30, 62], songs: [62, 86] } as const,
  bar: [4, 26] as const, // model bars
  rows: [
    [35, 46],
    [48, 59],
  ] as const, // Spotify's two search rows
  songTick: [66, 82] as const,
  axisY: 86,
  tickLabelY: 104,
};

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

// The labelled ticks, in ms: the smallest step that gives ≤ 6 of them.
const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300];
export function ticksFor(domainMs: number, plotPx: number): number[] {
  const domain = Math.max(1, fin(domainMs) ?? 1);
  // never closer than ~44px apart, whatever the plot's width
  const maxTicks = Math.max(2, Math.min(6, Math.floor((fin(plotPx) ?? 0) / 44) + 1));
  let step = STEPS[STEPS.length - 1]! * 1000;
  for (const s of STEPS) {
    if (Math.floor(domain / (s * 1000)) + 1 <= maxTicks) {
      step = s * 1000;
      break;
    }
  }
  const out: number[] = [];
  for (let t = 0; t <= domain + 1e-6 && out.length < 64; t += step) out.push(t);
  return out;
}

export function tickLabel(ms: number): string {
  const s = Math.round((fin(ms) ?? 0) / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
}

// 14px Space Grotesk, measured in the page (2026-11-29): tabular digits are
// 8.2px, a space 3.6, letters ~6.8 on average. A slight overestimate keeps a
// label clear of what it must not touch.
export const textPx = (s: string) => {
  let w = 0;
  for (const ch of String(s ?? "")) w += /[0-9×]/.test(ch) ? 8.6 : ch === " " ? 3.6 : ch === "·" || ch === "." || ch === ":" ? 4 : 6.9;
  return w;
};

// T2 (the last tick ran into the total: "2022.8s"): a tick label is drawn
// only when its right edge stays 12px clear of the total's left edge. The
// first tick is start-anchored, the rest centred.
export function tickLabelsClearOf(
  ticks: { t: number; x: number; label: string | null }[],
  total: { x: number; text: string } | null
): { t: number; x: number; label: string | null }[] {
  if (!total) return ticks;
  const left = total.x - textPx(total.text);
  return ticks.map((k, i) => {
    if (!k.label) return k;
    const right = i === 0 ? k.x + textPx(k.label) : k.x + textPx(k.label) / 2;
    return right > left - 12 ? { ...k, label: null } : k;
  });
}

export type SpotifyStyle = "call" | "tick" | "cached" | "refused" | "failed" | "pending";

export interface SpotifyMark {
  ids: number[]; // one, or a bundle answered in the same pixels
  x: number;
  w: number;
  row: 0 | 1;
  style: SpotifyStyle;
  lead: number | null; // x where the wait for a slot began (asked), when it waited
  sep: boolean; // it starts where the mark before it in its row ends: a 1px gap is cut
  countLabel: { x: number; anchor: "start" | "end" } | null; // "×4", only where clear
}

export interface ModelBar {
  n: number;
  x: number;
  w: number;
  open: boolean; // still going (live), or cut off by a halt
  writes: boolean; // this call wrote the card
  failed: boolean;
  label: string | null; // inside the bar, only when it fits
}

export interface TraceLayout {
  domain: number;
  x: (t: number) => number;
  ticks: { t: number; x: number; label: string | null }[];
  totalLabel: { x: number; text: string } | null; // record/halted: the total at the axis's end
  nowX: number | null; // live only
  modelKnown: boolean; // the server reported its model calls
  modelNote: boolean; // ended (or well under way) and none were reported: say so in the lane
  bars: ModelBar[];
  spotify: SpotifyMark[];
  check: { x: number; w: number; open: boolean } | null;
  seed: { x: number; w: number } | null;
  writeMarks: { index: number; x: number }[];
  end: { x: number; kind: "stopped" | "failed" | "timeout" } | null;
}

export function markStyle(s: Pick<LoggedSearch, "outcome" | "cached" | "callMs" | "doneAt">): SpotifyStyle {
  if (s.doneAt === null && !s.outcome) return "pending";
  if (s.outcome === "budget" || s.outcome === "repeat-cap") return "refused";
  if (s.outcome === "failed" || s.outcome === "quota") return "failed";
  if (s.cached) return "cached";
  return typeof s.callMs === "number" ? "call" : "tick";
}

const MIN_W = { call: 2, tick: 2, cached: 6, refused: 3, failed: 3, pending: 2 } as const;
const STYLE_RANK: Record<SpotifyStyle, number> = { call: 5, failed: 4, tick: 3, cached: 2, refused: 1, pending: 0 };

export function layoutTrace(log: RunLog, nowMs: number, plotPx: number = TRACE.plotPx): TraceLayout {
  const ended = log.status !== "running";
  const now = ended ? (log.totalMs ?? lastMarkAt(log)) : Math.max(fin(nowMs) ?? 0, lastMarkAt(log));
  const domain = domainFor(now, ended);
  const x0 = TRACE.x0;
  const x1 = x0 + plotPx;
  const x = (t: number) => x0 + (Math.min(Math.max(fin(t) ?? 0, 0), domain) / domain) * plotPx;
  const m = log.marks;

  // axis
  let ticks = ticksFor(domain, plotPx).map((t) => ({ t, x: x(t), label: tickLabel(t) as string | null }));
  let totalLabel: TraceLayout["totalLabel"] = null;
  if (ended && log.totalMs !== null) {
    totalLabel = { x: x1, text: formatAt(log.totalMs) };
    ticks = tickLabelsClearOf(ticks, totalLabel);
  }

  // model calls
  const calls = callsOf(log);
  const writing = writingCalls(log, now);
  const bars: ModelBar[] = calls.map((c) => {
    const bx = x(c.at);
    const ex = x(callEnd(c, now));
    const w = Math.max(2, ex - bx);
    const writes = writing.has(c.n);
    const words = writes
      ? [`call ${c.n} · writes the card`, `${c.n} · writes the card`, "writes the card", `call ${c.n}`, `${c.n}`]
      : [`call ${c.n}`, `${c.n}`];
    const label = words.find((s) => textPx(s) + 10 <= w) ?? null;
    return { n: c.n, x: bx, w, open: c.doneAt === null, writes, failed: c.failed === true, label };
  });
  const modelKnown = calls.length > 0;
  const modelNote =
    !modelKnown && (ended || log.writes.length > 0 || log.searches.some((s) => s.doneAt !== null));

  // Spotify: each search where it ran, packed into two rows (two run at
  // once), in pixel space so nothing drawn overlaps; what can't fit is
  // bundled into the mark it touches and counted
  type Raw = { id: number; a: number; b: number; style: SpotifyStyle; lead: number | null };
  const raws: Raw[] = [];
  for (const s of log.searches) {
    const style = markStyle(s);
    if (style === "pending") {
      if (ended) continue; // never answered: in the list, not on the chart
      const a = x(s.at);
      raws.push({ id: s.id, a, b: Math.max(a + MIN_W.pending, x(now)), style, lead: null });
      continue;
    }
    if (s.doneAt === null) continue;
    const end = x(s.doneAt);
    const call = typeof s.callMs === "number" ? s.callMs : null;
    if (style === "call" || (style === "failed" && call !== null)) {
      const a = x(s.doneAt - (call ?? 0));
      const b = Math.max(a + MIN_W[style], end);
      const asked = x(s.at);
      raws.push({ id: s.id, a, b, style, lead: a - asked >= 3 ? asked : null });
    } else {
      const w = MIN_W[style];
      // 2026-11-29: a cache answer ends at its instant, so the call asked in
      // the same moment starts where it ends instead of losing a slot to it
      const a = style === "cached" ? end - w : end - w / 2;
      raws.push({ id: s.id, a, b: a + w, style, lead: null });
    }
  }
  raws.sort((p, q) => p.a - q.a || p.id - q.id);
  const rowEnd = [-Infinity, -Infinity];
  const rowLast: (SpotifyMark | null)[] = [null, null];
  const spotify: SpotifyMark[] = [];
  for (const r of raws) {
    // a call that starts as the one before it in its slot ends (the slot
    // passed straight on) touches it: that is a row of its own, with a cut
    const free = [0, 1].find((i) => rowEnd[i]! <= r.a + 1.5);
    if (free !== undefined) {
      const mark: SpotifyMark = {
        ids: [r.id],
        x: r.a,
        w: r.b - r.a,
        row: free as 0 | 1,
        style: r.style,
        lead: r.lead,
        sep: rowEnd[free]! > r.a - 1,
        countLabel: null,
      };
      spotify.push(mark);
      rowEnd[free] = r.b;
      rowLast[free] = mark;
      continue;
    }
    // both rows busy here: bundle into the row whose last mark it overlaps most
    const i = rowEnd[0]! >= rowEnd[1]! ? 0 : 1;
    const host = rowLast[i]!;
    const b = Math.max(host.x + host.w, r.b);
    host.ids.push(r.id);
    host.w = b - host.x;
    if (STYLE_RANK[r.style] > STYLE_RANK[host.style]) host.style = r.style;
    rowEnd[i] = b;
  }
  // a bundle's count ("×4") beside it, only where it touches nothing
  const occupied = (a: number, b: number, self: SpotifyMark) =>
    spotify.some((o) => o !== self && o.x < b + 2 && o.x + o.w > a - 2);
  for (const mk of spotify) {
    if (mk.ids.length < 2) continue;
    const text = `×${mk.ids.length}`;
    const w = textPx(text);
    const rx = mk.x + mk.w + 3;
    const lx = mk.x - 3;
    if (rx + w <= x1 && !occupied(rx, rx + w, mk)) mk.countLabel = { x: rx, anchor: "start" };
    else if (lx - w >= x0 && !occupied(lx - w, lx, mk)) mk.countLabel = { x: lx, anchor: "end" };
  }

  // the songs' check: one block, Spotify's work at the end
  const span = checkSpan(log);
  let check: TraceLayout["check"] = null;
  if (span || (m.checkAt !== null && !ended)) {
    const start = span?.start ?? m.checkAt!;
    const stillGoing = !ended && log.checks.length < Math.max(1, log.writes.length);
    const stop = stillGoing ? now : (span?.end ?? start);
    check = { x: x(start), w: Math.max(3, x(stop) - x(start)), open: stillGoing };
  }

  const seed = m.seedAt !== null ? { x: x(m.seedAt), w: Math.max(0, x(m.curateAt ?? now) - x(m.seedAt)) } : null;
  const writeMarks = log.writes.map((w) => ({ index: w.index, x: x(w.at) }));

  const end =
    log.status === "stopped" || log.status === "failed"
      ? {
          x: x(log.totalMs ?? now),
          kind: (log.status === "failed" && log.cause === "deadline" ? "timeout" : log.status) as
            | "stopped"
            | "failed"
            | "timeout",
        }
      : null;

  return {
    domain,
    x,
    ticks,
    totalLabel,
    nowX: ended ? null : x(now),
    modelKnown,
    modelNote,
    bars,
    spotify,
    check,
    seed,
    writeMarks,
    end,
  };
}

// When each keyboard stop happens on the chart: a model call when it left,
// a search when its call began (its answer, when the call isn't timed), a
// song when written, the check when it began.
export function eventTime(log: RunLog, ref: TraceEventRef): number {
  if (ref.lane === "model") return callsOf(log).find((c) => c.n === ref.n)?.at ?? 0;
  if (ref.lane === "search") {
    const s = log.searches.find((x) => x.id === ref.id);
    if (!s || s.doneAt === null) return s?.at ?? 0;
    return typeof s.callMs === "number" && !s.cached ? Math.max(0, s.doneAt - s.callMs) : s.doneAt;
  }
  if (ref.lane === "write") return log.writes.find((w) => w.index === ref.index)?.at ?? 0;
  return checkSpan(log)?.start ?? log.marks.checkAt ?? 0;
}

const LANE_ORDER = { model: 0, search: 1, write: 2, check: 3 } as const;

// The chart's keyboard order: chronological by drawn start, ties Model <
// Spotify < Songs < Check, then n/id/index. Unanswered searches are not stops.
export function eventOrder(log: RunLog): TraceEventRef[] {
  const refs: { ref: TraceEventRef; t: number; k: number }[] = [];
  for (const c of callsOf(log)) refs.push({ ref: { lane: "model", n: c.n }, t: c.at, k: c.n });
  for (const s of log.searches)
    if (s.doneAt !== null) refs.push({ ref: { lane: "search", id: s.id }, t: eventTime(log, { lane: "search", id: s.id }), k: s.id });
  for (const w of log.writes) refs.push({ ref: { lane: "write", index: w.index }, t: w.at, k: w.index });
  if (log.checks.length) refs.push({ ref: { lane: "check" }, t: eventTime(log, { lane: "check" }), k: 0 });
  refs.sort((a, b) => a.t - b.t || LANE_ORDER[a.ref.lane] - LANE_ORDER[b.ref.lane] || a.k - b.k);
  return refs.map((r) => r.ref);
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

// ── the words (2026-11-29, second pass): every string the panel prints
// about a run is made here, so one test can feed them hostile logs ──

// "the model 20.1s over 3 calls" — null when the server reported no calls
function modelPhrase(log: RunLog, now?: number): string | null {
  const ms = modelMs(log, now);
  if (ms === null) return null;
  return `the model ${formatSeconds(ms)} over ${plural(callsOf(log).length, "call", "calls")}`;
}
// "Spotify: 11 searches, 640 ms summed · 8 checked in 150 ms · 1 unverified"
function spotifyPhrase(log: RunLog): string {
  const parts: string[] = [];
  const n = log.searchCount;
  const sp = spotifySearchMs(log);
  if (n === 0) parts.push("no searches");
  // 2026-11-29: the calls' durations added up — two run at once, so this is
  // not a share of the total and must not read as one ("summed")
  else
    parts.push(
      sp !== null
        ? `Spotify: ${plural(n, "search", "searches")}, ${formatSeconds(sp)} summed`
        : plural(n, "search", "searches")
    );
  const c = checkMs(log);
  if (c !== null) parts.push(`${log.checks.length} checked in ${formatSeconds(c)}`);
  const missed = log.checks.filter((x) => !x.resolved).length;
  if (missed) parts.push(`${missed} unverified`);
  return parts.join(" · ");
}

// how a halted run ended, in the words its spine and Notice use
export function endWord(log: Pick<RunLog, "status" | "cause">): string {
  if (log.status === "stopped") return "Stopped";
  if (log.status === "failed") return log.cause === "deadline" ? "Timed out" : "Failed";
  return "Finished";
}

// The record's two default readout lines: the total, the model's share,
// then Spotify's. The figures are each labelled and never summed: the model
// and Spotify take turns, but searches overlap one another, and the server
// and network take the rest.
export function recordReadout(log: RunLog): [string, string] {
  const total = `${formatAt(log.totalMs ?? lastMarkAt(log))} in all`;
  const model = modelPhrase(log);
  return [model ? `${total} · ${model}` : total, spotifyPhrase(log)];
}

// "11 searches · 3 model calls" (the phone's record line)
export function searchSentence(log: RunLog): string {
  const n = log.searchCount;
  const searches = n === 0 ? "No searches" : plural(n, "search", "searches");
  const calls = callsOf(log).length || log.rounds || 0;
  return calls ? `${searches} · ${plural(calls, "model call", "model calls")}` : searches;
}

// A run's two default readout lines (enhance-never-gate: the chart's one text
// window says the run's story with nothing hovered). `finishing`: `done`
// arrived and the sleeve is putting its marks down one at a time.
export function defaultReadout(log: RunLog, opts: { finishing?: boolean; now?: number } = {}): [string, string] {
  // `done` has arrived (the log is a record now) while the sleeve still puts
  // its marks down: the check's one fact, stated once, plainly (L6)
  if (opts.finishing && log.checks.length && log.status !== "stopped" && log.status !== "failed") {
    return [`${log.checks.length} checked in ${formatSeconds(checkMs(log))} — shown on the card one at a time`, recordReadout(log)[0]];
  }
  if (log.status === "running") {
    const running = modelPhrase(log, opts.now);
    const second = running ? cap(running) + (log.searchCount ? ` · ${plural(log.searchCount, "search", "searches")}` : "") : "";
    const latest = latestEvent(log);
    if (latest) return [latest, second];
    if (log.marks.seedAt !== null && log.marks.curateAt === null) return ["Reading your playlist…", ""];
    return ["Waiting for the model's first answer…", ""];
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
    const open = openCall(log);
    const during = open ? `model call ${open.n} was still going` : null;
    const model = modelPhrase(log);
    const second = [during, model && !open ? cap(model) : null, !open ? spotifyPhrase(log) : null].filter(Boolean).join(" · ");
    return [`${endWord(log)} at ${formatAt(log.totalMs ?? lastMarkAt(log))} — ${what}`, cap(second)];
  }
  return recordReadout(log);
}

// "Latest: …": the newest event on the timeline
function latestEvent(log: RunLog): string | null {
  let best: { t: number; text: string } | null = null;
  const see = (t: number, text: string) => {
    if (!best || t >= best.t) best = { t, text };
  };
  for (const c of callsOf(log)) {
    see(c.at, `Latest: model call ${c.n} started at ${formatAt(c.at)}`);
    if (c.doneAt !== null)
      see(
        c.doneAt,
        `Latest: model call ${c.n} answered in ${formatSeconds(c.doneAt - c.at)}` +
          (c.committed ? " with the card" : c.searches ? `, asking for ${plural(c.searches, "search", "searches")}` : "")
      );
  }
  for (const s of log.searches) {
    if (s.doneAt === null) continue;
    see(s.doneAt, `Latest: Spotify answered ${quote(s.query || `search ${s.id}`)} at ${formatAt(s.doneAt)}`);
  }
  for (const w of log.writes)
    see(w.at, `Latest: ${log.kind === "make" ? "wrote" : "rewrote"} ${songNumber(w.index)} ${songName(w)}`);
  if (log.checks.length) {
    const t = Math.max(...log.checks.map((c) => c.at));
    // no number: the sleeve paces the marks, and its count is the one on screen
    see(t, "Latest: checking the songs on Spotify");
  }
  return (best as { t: number; text: string } | null)?.text ?? null;
}

const OUTCOME_LINE = {
  budget: "refused: the run's search allowance was used up",
  "repeat-cap": "refused: the run's repeat searches were used up",
  failed: "Spotify didn't answer",
  quota: "Spotify's daily limit ran out",
} as const;

// "10 → 04 06" / "10 → none" / "10" (live) / "searching…" / "refused" — the
// search list's last column, under its header "results → songs" (T11: the
// count stays on the finished card beside what it led to)
export function yieldText(log: RunLog, s: LoggedSearch, position: (i: number) => string = songNumber): string {
  if (s.outcome === "budget" || s.outcome === "repeat-cap") return "refused";
  if (s.outcome === "failed" || s.outcome === "quota") return "no answer";
  if (s.doneAt === null) return log.status === "running" ? "searching…" : "no answer";
  const n = fin(s.count);
  const found = n !== null ? String(n) : "";
  if (!log.sources) return found;
  const made = yieldsOf(log, s.id).map((i) => safePos(position, i));
  return `${found}${found ? " " : ""}→ ${made.length ? made.join(" ") : "none"}`;
}
const safePos = (position: (i: number) => string, i: number) => {
  const p = position(i);
  return typeof p === "string" && /^\d\d$/.test(p) ? p : songNumber(i);
};

// The readout for one event on the chart (or a bundle of searches).
export function eventReadout(
  log: RunLog,
  ref: TraceEventRef,
  label?: (index: number) => string | null,
  bundle?: number[]
): [string, string] {
  const pos = (i: number) => safePos((j) => (label?.(j) ?? songNumber(j)).slice(0, 2), i);
  if (ref.lane === "model") {
    const calls = callsOf(log);
    const c = calls.find((x) => x.n === ref.n);
    if (!c) return ["", ""];
    const end = endOf(log);
    const open = c.doneAt === null;
    const dur = formatSeconds(callEnd(c, end) - c.at);
    const head = `Model call ${c.n} · ${dur}${open ? (log.status === "running" ? " so far" : "") : ""}`;
    const span = `${formatAt(c.at)} → ${open ? (log.status === "running" ? "now" : formatAt(end)) : formatAt(c.doneAt)}`;
    let what: string;
    if (c.failed) what = "it failed — no answer came back";
    else if (open) what = log.status === "running" ? "waiting for its answer" : `cut off: ${endWord(log).toLowerCase()} before it answered`;
    else if (writingCalls(log).has(c.n)) {
      const later = calls.some((x) => x.n > c.n && writingCalls(log).has(x.n));
      what = later ? "wrote a card the check sent back" : `wrote the card (${plural(log.writes.length, "song", "songs")})`;
    } else if (c.searches) what = `asked for ${plural(c.searches, "Spotify search", "Spotify searches")}`;
    else what = "answered";
    return [head, `${span} · ${what}`];
  }
  if (ref.lane === "search") {
    const ids = bundle && bundle.length > 1 ? bundle : [ref.id];
    if (ids.length > 1) {
      const ss = ids.map((id) => log.searches.find((x) => x.id === id)).filter((x): x is LoggedSearch => !!x);
      const cached = ss.filter((x) => x.cached).length;
      const at = Math.min(...ss.map((x) => x.doneAt ?? x.at));
      return [
        `${ss.length} searches here: ${ss.map((x) => quote(x.query || `search ${x.id}`)).join(", ")}`,
        `answered from ${formatAt(at)}${cached ? ` · ${cached} from the cache` : ""} · arrow keys step through each`,
      ];
    }
    const s = log.searches.find((x) => x.id === ref.id);
    if (!s) return ["", ""];
    const head = [quote(s.query || `search ${s.id}`)];
    const y = yieldText(log, s, pos);
    if (y && s.outcome === "results") head.push(/→/.test(y) ? `${y.replace(/^(\d+) →/, "$1 results →")}` : `${y} results`);
    const parts = [`asked at ${formatAt(s.at)}`];
    if (s.outcome && s.outcome !== "results") parts.push(OUTCOME_LINE[s.outcome]);
    else if (s.cached) parts.push("from the cache, no Spotify call");
    else if (typeof s.callMs === "number") {
      if (typeof s.waitMs === "number" && s.waitMs >= 50) parts.push(`waited ${formatSeconds(s.waitMs)} for a slot`);
      parts.push(`Spotify took ${formatSeconds(s.callMs)}`);
    } else if (s.doneAt !== null) parts.push(`answered at ${formatAt(s.doneAt)}`);
    return [head.join(" · "), parts.join(" · ")];
  }
  if (ref.lane === "write") {
    const w = log.writes.find((x) => x.index === ref.index);
    if (!w) return ["", ""];
    const name = label?.(w.index) ?? `${songNumber(w.index)} ${songName(w)}`;
    const verb = log.kind === "make" ? "written" : "rewritten";
    const src = sourceLine(log, w.index);
    const tail = src ? src.line : log.status === "running" ? "where it came from is known when the run finishes" : "";
    return [`${name}`, `${verb} at ${formatAt(w.at)}${tail ? ` · ${tail}` : ""}`];
  }
  const missed = log.checks.filter((c) => !c.resolved).map((c) => songNumber(c.index));
  const found = log.checks.length - missed.length;
  return [
    `${log.checks.length} checked in ${formatSeconds(checkMs(log))} — ${found} found${
      missed.length ? `, ${missed.length} unverified (${missed.join(", ")})` : ""
    }`,
    log.kind === "make"
      ? "Spotify looked each song up; the card showed the results one at a time"
      : "Spotify looked up each changed song",
  ];
}

// the text equivalent of the chart: every event, from the same log
export function eventRows(log: RunLog, label?: (index: number) => string | null): { t: number; kind: string; detail: string }[] {
  const rows: { t: number; kind: string; detail: string }[] = [];
  if (log.marks.seedAt !== null) rows.push({ t: log.marks.seedAt, kind: "Spotify", detail: "reading your playlist" });
  for (const c of callsOf(log)) {
    const [l1, l2] = eventReadout(log, { lane: "model", n: c.n }, label);
    rows.push({ t: c.at, kind: "model", detail: `${l1}; ${l2}` });
  }
  for (const s of log.searches) {
    const [l1, l2] = eventReadout(log, { lane: "search", id: s.id }, label);
    rows.push({ t: s.at, kind: "Spotify search", detail: s.doneAt === null ? `${l1}; not answered` : `${l1}; ${l2}` });
  }
  for (const w of log.writes) {
    const [l1, l2] = eventReadout(log, { lane: "write", index: w.index }, label);
    rows.push({ t: w.at, kind: "song", detail: `${l1}; ${l2}` });
  }
  if (log.checks.length) {
    const [l1] = eventReadout(log, { lane: "check" }, label);
    rows.push({ t: eventTime(log, { lane: "check" }), kind: "Spotify check", detail: l1 });
  }
  if (log.status !== "running" && log.totalMs !== null)
    rows.push({ t: log.totalMs, kind: "end", detail: endWord(log).toLowerCase() });
  return rows.sort((a, b) => a.t - b.t);
}

// ── takes ──

const positions = (ix: number[]) => ix.filter(isIndex).map((i) => songNumber(i)).join(", ");

// what a take did, in a few words: "made" / "changed 02, 04" / "replaced 05"
export function takeWhat(log: RunLog): string {
  // a running take hasn't done it yet: say what it is doing, never a result
  if (log.status === "running")
    return log.kind === "make" ? "being made" : log.kind === "replace" ? "replacing a song" : "refining";
  if (log.kind === "make") return "made from your prompt";
  if (log.kind === "replace") return log.changed.length ? `replaced ${positions(log.changed)}` : "replaced a song";
  return log.changed.length ? `changed ${positions(log.changed)}` : "rewrote the words";
}

// the one-line summary of a take (one take: the whole story; with the
// per-take rows above it, only what the rows don't say)
export function takeSummary(
  log: RunLog,
  opts: { current: boolean; undone: boolean; saved: boolean; currentTake?: number; rows?: boolean }
): string {
  const prefix = opts.current ? (opts.saved ? "Saved · " : "On the card · ") : "";
  const t = `Take ${log.take}`;
  if (opts.undone) return `${t} · undone — the card is back on take ${opts.currentTake ?? log.take - 1}`;
  const ask = log.ask ? quote(log.ask) : "";
  if (log.status === "running") {
    const what = log.kind === "make" ? "being made" : ask || "replacing a song";
    // with the rows above, the row already says it is live
    return opts.rows ? `${t} · ${what}` : `${t} · ${what} · running`;
  }
  if (opts.rows) return `${prefix}${t}${log.kind !== "make" && ask ? ` · ${ask}` : ` · ${takeWhat(log)}`}`;
  const total = formatAt(log.totalMs ?? lastMarkAt(log));
  // the chart's readout under it gives the figures; this says which take
  if (log.kind === "make") return `${prefix}${t} · made from your prompt in ${total}`;
  if (log.kind === "replace") return `${prefix}${t} · ${takeWhat(log)} · ${total}`;
  return `${prefix}${t} · ${ask ? `${ask} · ` : ""}${takeWhat(log)} · ${total}`;
}

// T9 (2026-11-29): one compact row per take on a SHARED scale, so takes
// compare at a glance — the bar is the take's length, its solid parts the
// model's calls. Returns geometry in fractions of the row's bar width.
export interface TakeRow {
  take: number;
  total: string; // "22.8s" / "running"
  what: string;
  searches: string; // "11 searches"
  frac: number; // the take's length on the shared scale, 0…1
  calls: { a: number; b: number; writes: boolean }[]; // fractions of the shared scale
}
export function takeRows(logs: RunLog[], undone: number[] = []): TakeRow[] {
  const lengths = logs.map((l) => endOf(l));
  const scale = Math.max(1, ...lengths);
  return logs.map((l, i) => {
    const end = lengths[i]!;
    const writing = writingCalls(l);
    return {
      take: l.take,
      // "live" fits the narrow total column; "running" ran into the words
      total: l.status === "running" ? "live" : undone.includes(l.take) ? "undone" : formatAt(end),
      // the row's column is narrow: the make says only where it came from
      what: l.kind === "make" && l.status !== "running" ? "from your prompt" : takeWhat(l),
      searches: plural(l.searchCount, "search", "searches"),
      frac: Math.min(1, end / scale),
      calls: callsOf(l).map((c) => ({
        a: Math.min(1, c.at / scale),
        b: Math.min(1, callEnd(c, end) / scale),
        writes: writing.has(c.n),
      })),
    };
  });
}

// "Searches · 70 · 64 listed" when the server listed fewer than it ran (T7)
export function searchesHeading(log: RunLog): string {
  const n = log.searchCount;
  const listed = log.searches.length;
  return listed < n ? `Searches · ${n} · ${listed} listed` : `Searches · ${n}`;
}
