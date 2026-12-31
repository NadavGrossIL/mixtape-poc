// The runs book: a bounded, durable record of recent curator runs, for the
// owner's fleet view (/runs). runTrace.ts is the story of ONE run, told to
// the visitor who is watching it; this is every run, told to the person
// operating the service — when each started, how it ended and why, where
// its time went, what it searched, and what it cost.
//
// Observation only. A run never waits on this module and nothing here can
// throw into one: the route hands every stream event it already sends to
// `observe` (routes/runs.ts wraps sendEvent), and every entry point below catches.
// Nothing here is sent to the model.
//
// What it keeps is owner-only data — the visitor's prompt, the model's
// search queries, token counts — so the routes that read it sit behind
// requireOwner, the file is 0600, and every text field is capped.
//
// Bounded: the last MAX_RUNS runs (older ones are dropped as new ones
// start), MAX_REFUSALS refusals, MAX_SEARCHES searches and MAX_CALLS model
// calls per run, prompts cut to MAX_PROMPT_CHARS. The file is a few hundred
// KB at most. An ephemeral disk just starts empty (metrics.ts, same story).
//
// A factory, not a singleton: the directory and the clock are arguments, so
// the tests need no server and no wall clock (add-a-server-route.md §1).

import fs from "node:fs";
import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { errorMessage } from "./errors.ts";

const MAX_RUNS = 300;
const MAX_REFUSALS = 500;
const MAX_PROMPT_CHARS = 160;
const MAX_QUERY_CHARS = 80;
const MAX_SEARCHES = 40;
const MAX_CALLS = 12;
// how many of the newest runs the snapshot sends in full (searches, calls);
// every kept run is still in `points` and in the aggregates
const RECENT_FULL = 60;
const FLUSH_MS = 1000;

// The cost estimate's one assumption: Anthropic's list price per million
// tokens for the model the curator runs on. LangChain's input count includes
// prompt-cache reads and writes, priced here at the full input rate, so the
// figure is an upper estimate. A model not in this table gets no estimate
// rather than a wrong one.
const PRICES: Record<string, { inputPerMTok: number; outputPerMTok: number }> = {
  "claude-sonnet-5": { inputPerMTok: 2, outputPerMTok: 10 },
  "claude-sonnet-5-5": { inputPerMTok: 2, outputPerMTok: 10 },
  "claude-opus-5-5": { inputPerMTok: 4, outputPerMTok: 20 },
};

type RunKind = "new" | "refine";
// interrupted: the server stopped (a redeploy, a crash) while the run was
// still going — found as "running" when the file was loaded again
type RunStatus = "running" | "done" | "failed" | "stopped" | "interrupted";
type Phase = "seed" | "curate" | "check";
type SearchOutcome = "results" | "repeat-cap" | "budget" | "failed" | "quota";

type CallRec = { n: number; at: number; ms?: number; searches?: number; committed?: boolean; failed?: boolean };
type SearchRec = {
  id: number;
  query: string;
  at: number;
  ms?: number;
  waitMs?: number;
  callMs?: number;
  cached?: boolean;
  count?: number;
  outcome?: SearchOutcome;
};

// Where a finished run's wall clock went, partitioned so the four add up to
// the total: model = the model calls (sequential), search = the union of the
// search intervals (two run at a time, so their sum would double-count),
// check = the check phase's wall clock, other = the rest (seed read, card
// parse, the stream itself).
type Split = { modelMs: number; searchMs: number; checkMs: number; otherMs: number };

type RunRecord = {
  id: string;
  kind: RunKind;
  startedAt: number; // epoch ms, server clock
  status: RunStatus;
  code?: string; // failureCode.ts RunFailureCode, or "interrupted"
  phase?: Phase; // where it failed
  lastAt: number; // ms since start of the last thing seen
  durationMs?: number; // set once it ends
  prompt: string;
  calls: CallRec[];
  searches: SearchRec[];
  searchCount: number; // every search asked, past the kept cap
  checkAt?: number; // when the check began, ms since start
  checkMs?: number; // the check's wall clock
  written: number; // songs written (track / change events)
  checked: number; // songs checked on Spotify (resolved events)
  verified: number; // ...that Spotify confirmed
  tokensIn?: number;
  tokensOut?: number;
  split?: Split;
};

type Refusal = { at: number; kind: RunKind; code: string };

// ── pure maths ───────────────────────────────────────────────

// Linear-interpolated percentile (the spreadsheet PERCENTILE.INC). null for
// no data, so a tile can say "no runs" instead of printing 0.
function percentile(xs: number[], p: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const i = (s.length - 1) * p;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return s[lo]! + (s[hi]! - s[lo]!) * (i - lo);
}

// Total length of a set of intervals, overlaps counted once.
function unionMs(spans: [number, number][]): number {
  const s = spans.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  let total = 0;
  let end = -Infinity;
  let start = -Infinity;
  for (const [a, b] of s) {
    if (a > end) {
      if (end > start) total += end - start;
      start = a;
      end = b;
    } else if (b > end) end = b;
  }
  if (end > start) total += end - start;
  return total;
}

function splitOf(r: RunRecord): Split | undefined {
  if (r.durationMs === undefined) return undefined;
  const modelMs = r.calls.reduce((a, c) => a + (c.ms ?? 0), 0);
  const searchMs = unionMs(r.searches.map((s) => [s.at, s.at + (s.ms ?? 0)]));
  const checkMs = r.checkMs ?? 0;
  const otherMs = Math.max(0, r.durationMs - modelMs - searchMs - checkMs);
  return { modelMs, searchMs, checkMs, otherMs };
}

function costOf(r: { tokensIn?: number; tokensOut?: number }, model: string): number | null {
  const price = PRICES[model];
  if (!price || r.tokensIn === undefined || r.tokensOut === undefined) return null;
  return (r.tokensIn * price.inputPerMTok + r.tokensOut * price.outputPerMTok) / 1e6;
}

// "[curator-lc] run generate: card | 3 rounds | 7 live searches | tokens
// 12345 in, 890 out | 28.4 s" (lc/runLog.ts runSummary), with the logbook's
// scope already stripped or not. The test feeds it runSummary's own output,
// so a change to that line fails here rather than silently zeroing the cost.
function parseRunSummary(msg: string): { tokensIn: number; tokensOut: number } | null {
  if (!/^(\[curator-lc\]\s*)?run (generate|adjust)/.test(msg)) return null;
  const m = /tokens (\d+) in, (\d+) out/.exec(msg);
  return m ? { tokensIn: Number(m[1]), tokensOut: Number(m[2]) } : null;
}

type Window = "hour" | "today" | "all";
type KindFilter = "all" | RunKind;

// The window's start, server clock. "today" is the server's UTC day — the
// same day the caps and the funnel break on (caps.ts today()).
function windowStart(w: Window, now: number): number {
  if (w === "hour") return now - 3_600_000;
  if (w === "today") {
    const d = new Date(now);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  }
  return 0;
}

type Dist = { n: number; p50: number | null; p95: number | null; max: number | null };
function dist(xs: number[]): Dist {
  return { n: xs.length, p50: percentile(xs, 0.5), p95: percentile(xs, 0.95), max: xs.length ? Math.max(...xs) : null };
}

const FAILED_LIKE: RunStatus[] = ["failed", "interrupted"];

type Summary = {
  from: number; // window start, epoch ms (the first kept run for "all")
  started: number;
  running: number;
  done: number;
  failed: number; // failed + interrupted
  stopped: number;
  // done ÷ (done + failed): of the runs that finished, how many gave a card.
  // A visitor stopping a run is neither, and is reported on its own.
  successRate: number | null;
  stopRate: number | null; // stopped ÷ every ended run
  timeToCard: Dist; // done runs, ms
  model: Dist; // done runs, ms in model calls
  spotify: Dist; // done runs, ms in searches + the check
  modelShare: number | null; // median of model ÷ total, done runs
  cost: { n: number; p50: number | null; total: number | null; tokensInP50: number | null; tokensOutP50: number | null };
  buckets: { at: number; done: number; failed: number; stopped: number; running: number }[];
  bucketMs: number;
  failures: { code: string; n: number; lastAt: number; phase?: Phase }[];
  refusals: { code: string; n: number }[];
  searches: {
    runs: number; // runs that searched at all
    total: number;
    cached: number;
    answered: number; // results + failed + quota: a search that was called
    outcomes: Record<SearchOutcome, number>;
    perRun: Dist;
    liveCall: Dist; // a live Spotify search's own call time, ms
  };
};

const BUCKETS = 12;
const NICE_BUCKETS = [1, 2, 5, 10, 15, 30, 60, 120, 180, 240, 360, 720, 1440].map((m) => m * 60_000);

function summarize(
  runs: RunRecord[],
  refusals: Refusal[],
  { since, now, kind = "all", model }: { since: number; now: number; kind?: KindFilter; model: string }
): Summary {
  const inWin = runs.filter((r) => r.startedAt >= since && (kind === "all" || r.kind === kind));
  const by = (s: RunStatus[]) => inWin.filter((r) => s.includes(r.status));
  const done = by(["done"]);
  const failed = by(FAILED_LIKE);
  const stopped = by(["stopped"]);
  const finished = done.length + failed.length;
  const ended = finished + stopped.length;

  const splits = done.map((r) => r.split ?? splitOf(r)).filter((s): s is Split => Boolean(s));
  const shares = done
    .map((r) => {
      const s = r.split ?? splitOf(r);
      return s && r.durationMs ? s.modelMs / r.durationMs : null;
    })
    .filter((x): x is number => x !== null);

  const costs = inWin.map((r) => costOf(r, model)).filter((c): c is number => c !== null);
  const withTokens = inWin.filter((r) => r.tokensIn !== undefined);

  // the buckets span the window; for "all kept", from the oldest kept run
  const from = since > 0 ? since : Math.min(now, ...inWin.map((r) => r.startedAt));
  // a round bucket width (5 min, 2 h…) giving at most BUCKETS bars, the
  // first starting where the window does
  const span = Math.max(60_000, now - from);
  const bucketMs =
    NICE_BUCKETS.find((b) => span / b <= BUCKETS) ?? Math.ceil(span / BUCKETS / 86_400_000) * 86_400_000;
  const start = from;
  const buckets = Array.from({ length: Math.max(1, Math.ceil(span / bucketMs)) }, (_, i) => ({
    at: start + i * bucketMs,
    done: 0,
    failed: 0,
    stopped: 0,
    running: 0,
  }));
  for (const r of inWin) {
    const i = Math.floor((r.startedAt - start) / bucketMs);
    const b = buckets[Math.min(buckets.length - 1, Math.max(0, i))]!;
    if (r.status === "done") b.done++;
    else if (FAILED_LIKE.includes(r.status)) b.failed++;
    else if (r.status === "stopped") b.stopped++;
    else b.running++;
  }

  const fails = new Map<string, { code: string; n: number; lastAt: number; phase?: Phase }>();
  for (const r of failed) {
    const code = r.code ?? "failed";
    const f = fails.get(code) ?? { code, n: 0, lastAt: 0 };
    f.n++;
    if (r.startedAt >= f.lastAt) {
      f.lastAt = r.startedAt;
      if (r.phase) f.phase = r.phase;
    }
    fails.set(code, f);
  }
  const refused = new Map<string, number>();
  for (const x of refusals) {
    if (x.at < since || (kind !== "all" && x.kind !== kind)) continue;
    refused.set(x.code, (refused.get(x.code) ?? 0) + 1);
  }

  const outcomes: Record<SearchOutcome, number> = { results: 0, "repeat-cap": 0, budget: 0, failed: 0, quota: 0 };
  let total = 0;
  let cached = 0;
  const live: number[] = [];
  for (const r of inWin) {
    total += r.searchCount;
    for (const s of r.searches) {
      if (s.outcome) outcomes[s.outcome]++;
      if (s.cached) cached++;
      else if (s.callMs !== undefined && s.outcome === "results") live.push(s.callMs);
    }
  }
  const searched = inWin.filter((r) => r.status !== "running");

  return {
    from,
    started: inWin.length,
    running: by(["running"]).length,
    done: done.length,
    failed: failed.length,
    stopped: stopped.length,
    successRate: finished ? done.length / finished : null,
    stopRate: ended ? stopped.length / ended : null,
    timeToCard: dist(done.map((r) => r.durationMs ?? 0)),
    model: dist(splits.map((s) => s.modelMs)),
    spotify: dist(splits.map((s) => s.searchMs + s.checkMs)),
    modelShare: percentile(shares, 0.5),
    cost: {
      n: costs.length,
      p50: percentile(costs, 0.5),
      total: costs.length ? costs.reduce((a, c) => a + c, 0) : null,
      tokensInP50: percentile(withTokens.map((r) => r.tokensIn!), 0.5),
      tokensOutP50: percentile(withTokens.map((r) => r.tokensOut ?? 0), 0.5),
    },
    buckets,
    bucketMs,
    failures: [...fails.values()].sort((a, b) => b.n - a.n || b.lastAt - a.lastAt),
    refusals: [...refused.entries()].map(([code, n]) => ({ code, n })).sort((a, b) => b.n - a.n),
    searches: {
      runs: inWin.filter((r) => r.searchCount > 0).length,
      total,
      cached,
      answered: outcomes.results + outcomes.failed + outcomes.quota,
      outcomes,
      perRun: dist(searched.map((r) => r.searchCount)),
      liveCall: dist(live),
    },
  };
}

// ── the book ─────────────────────────────────────────────────

type Snapshot = {
  rev: number;
  now: number;
  model: string;
  price: { inputPerMTok: number; outputPerMTok: number } | null;
  // newest first, in full
  recent: RunRecord[];
  // every kept run, one line each, for the distribution
  points: {
    id: string;
    kind: RunKind;
    status: RunStatus;
    startedAt: number;
    durationMs: number | null;
    split: Split | null;
  }[];
  summary: Record<Window, Record<KindFilter, Summary>>;
  kept: { runs: number; max: number; since: number | null };
};

interface Observer {
  readonly id: string;
  event(name: string, data: unknown): void;
  tokens(t: { tokensIn: number; tokensOut: number }): void;
  closed(): void;
}

interface BookOptions {
  dir: string;
  now?: () => number;
  // the model the curator runs on, for the cost estimate
  model?: string;
  id?: () => string;
}

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

function makeRunsBook({ dir, now = Date.now, model = "claude-sonnet-5", id }: BookOptions) {
  const file = path.join(dir, ".runs.json");
  let runs: RunRecord[] | null = null;
  let refusals: Refusal[] = [];
  // seeded by the clock, not 1: after a restart a page holding the old
  // process's rev could otherwise be told "unchanged" (review 2026-11-29)
  let rev = Date.now();
  let pending: NodeJS.Timeout | null = null;
  let warned = false;
  let seq = 0;
  const nextId = id ?? (() => `${now().toString(36)}${(++seq).toString(36)}${Math.random().toString(36).slice(2, 6)}`);

  function load(): RunRecord[] {
    if (runs) return runs;
    runs = [];
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      if (raw && Array.isArray(raw.runs)) {
        for (const r of raw.runs.slice(-MAX_RUNS)) {
          const clean = sanitize(r);
          if (!clean) continue;
          // still "running" in the file: the process that owned it is gone
          if (clean.status === "running") {
            clean.status = "interrupted";
            clean.code = "interrupted";
            clean.durationMs = clean.lastAt;
          }
          runs.push(clean);
        }
      }
      if (raw && Array.isArray(raw.refusals)) {
        refusals = raw.refusals
          .filter((x: unknown) => num(obj(x).at) !== undefined && typeof obj(x).code === "string")
          .map((x: Refusal) => ({ at: x.at, kind: x.kind === "refine" ? "refine" : "new", code: String(x.code).slice(0, 32) }))
          .slice(-MAX_REFUSALS);
      }
    } catch (err) {
      // no file: no history. A file that is there but can't be read or
      // parsed is set aside, not overwritten by the next flush (review
      // 2026-11-29).
      if ((err as { code?: string })?.code !== "ENOENT") {
        try {
          fs.renameSync(file, `${file}.bad`);
        } catch {
          // can't move it either: carry on in memory
        }
      }
    }
    return runs;
  }

  function flush(): void {
    if (pending) {
      clearTimeout(pending);
      pending = null;
    }
    if (!runs) return;
    try {
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ runs, refusals }), { mode: 0o600 });
      fs.chmodSync(tmp, 0o600);
      fs.renameSync(tmp, file);
    } catch (err) {
      if (!warned) {
        warned = true;
        console.warn(`[runs] can't write ${file}: ${errorMessage(err)} — keeping runs in memory only`);
      }
    }
  }

  // Every change bumps `rev` (what the page polls on); only the ones worth
  // keeping across a restart — a run starting or ending, its tokens, a
  // refusal — schedule a write. Mid-run events stay in memory: a run cut
  // by a restart is reloaded as interrupted either way.
  function changed(persist = true): void {
    rev++;
    if (!persist || pending) return;
    pending = setTimeout(flush, FLUSH_MS);
    pending.unref?.();
  }

  function guard<A extends unknown[]>(fn: (...a: A) => void): (...a: A) => void {
    return (...a) => {
      try {
        fn(...a);
      } catch {
        // the record is observation; a run must never pay for it
      }
    };
  }

  const inert: Observer = { id: "", event() {}, tokens() {}, closed() {} };

  function start(kind: RunKind, prompt: string): Observer {
    try {
      const list = load();
      const startedAt = now();
      const r: RunRecord = {
        id: nextId(),
        kind,
        startedAt,
        status: "running",
        lastAt: 0,
        prompt: String(prompt).slice(0, MAX_PROMPT_CHARS),
        calls: [],
        searches: [],
        searchCount: 0,
        written: 0,
        checked: 0,
        verified: 0,
      };
      list.push(r);
      if (list.length > MAX_RUNS) list.splice(0, list.length - MAX_RUNS);
      changed();
      const since = () => now() - startedAt;
      const end = (status: RunStatus, at = since()) => {
        r.status = status;
        r.durationMs = Math.max(r.lastAt, at);
        r.split = splitOf(r);
      };
      return {
        id: r.id,
        event: guard((name: string, data: unknown) => {
          if (r.status !== "running") return;
          const d = obj(data);
          const at = num(d.at) ?? since();
          r.lastAt = Math.max(r.lastAt, at);
          switch (name) {
            case "round": {
              const n = num(d.n);
              if (n !== undefined && r.calls.length < MAX_CALLS) r.calls.push({ n, at });
              break;
            }
            case "rounded": {
              const c = r.calls.find((x) => x.n === d.n);
              if (!c) break;
              c.ms = num(d.ms) ?? at - c.at;
              if (num(d.searches) !== undefined) c.searches = num(d.searches);
              if (d.committed === true) c.committed = true;
              if (d.failed === true) c.failed = true;
              break;
            }
            case "search": {
              r.searchCount++;
              const sid = num(d.id);
              if (sid !== undefined && r.searches.length < MAX_SEARCHES) {
                r.searches.push({ id: sid, query: String(d.query ?? "").slice(0, MAX_QUERY_CHARS), at });
              }
              break;
            }
            case "searched": {
              const s = r.searches.find((x) => x.id === d.id);
              if (!s) break;
              s.ms = num(d.ms) ?? at - s.at;
              s.waitMs = num(d.waitMs);
              s.callMs = num(d.callMs);
              s.cached = d.cached === true;
              s.count = num(d.count);
              if (typeof d.outcome === "string") s.outcome = d.outcome as SearchOutcome;
              break;
            }
            case "track":
            case "change":
              r.written++;
              break;
            case "curated":
            case "adjusted":
              r.checkAt ??= at;
              break;
            case "resolving":
              r.checkAt ??= at;
              break;
            case "resolved":
              r.checked++;
              if (d.resolved === true) r.verified++;
              break;
            case "done": {
              // the trace on `done` is the run's own account: take its
              // timings over what was pieced together from the events
              const t = obj(d.trace);
              if (Array.isArray(t.calls)) {
                r.calls = t.calls.slice(0, MAX_CALLS).map((c: CallRec) => ({
                  n: c.n,
                  at: c.at,
                  ...(num(c.ms) !== undefined ? { ms: c.ms } : {}),
                  ...(num(c.searches) !== undefined ? { searches: c.searches } : {}),
                  ...(c.committed ? { committed: true } : {}),
                  ...(c.failed ? { failed: true } : {}),
                }));
              }
              const check = Array.isArray(t.phases) ? t.phases.find((p: { phase?: string }) => p?.phase === "check") : null;
              if (check) {
                r.checkAt = num(check.at) ?? r.checkAt;
                r.checkMs = num(check.ms);
              }
              if (num(t.searchCount) !== undefined) r.searchCount = Math.max(r.searchCount, num(t.searchCount)!);
              end("done", num(t.totalMs) ?? since());
              break;
            }
            case "error": {
              r.code = typeof d.code === "string" ? d.code.slice(0, 32) : "failed";
              if (d.phase === "seed" || d.phase === "curate" || d.phase === "check") r.phase = d.phase;
              if (r.checkAt !== undefined) r.checkMs = since() - r.checkAt;
              end("failed");
              break;
            }
            default:
              return; // nothing this book records
          }
          changed(name === "done" || name === "error");
        }),
        tokens: guard((t: { tokensIn: number; tokensOut: number }) => {
          r.tokensIn = (r.tokensIn ?? 0) + t.tokensIn;
          r.tokensOut = (r.tokensOut ?? 0) + t.tokensOut;
          changed();
        }),
        // the stream closed: with neither `done` nor `error` first, the
        // visitor left (or the connection was cut) and the run was stopped
        closed: guard(() => {
          if (r.status !== "running") return;
          if (r.checkAt !== undefined) r.checkMs = since() - r.checkAt;
          end("stopped");
          changed();
        }),
      };
    } catch {
      return inert;
    }
  }

  // A run refused before it started (a daily cap, no API key): no stream,
  // no cost — counted so the owner sees the demand the caps turned away.
  const refused = guard((kind: RunKind, code: string) => {
    load();
    refusals.push({ at: now(), kind, code: String(code).slice(0, 32) });
    if (refusals.length > MAX_REFUSALS) refusals.splice(0, refusals.length - MAX_REFUSALS);
    changed();
  });

  function snapshot(): Snapshot {
    const list = load();
    const t = now();
    const windows: Window[] = ["hour", "today", "all"];
    const kinds: KindFilter[] = ["all", "new", "refine"];
    const summary = Object.fromEntries(
      windows.map((w) => [
        w,
        Object.fromEntries(kinds.map((k) => [k, summarize(list, refusals, { since: windowStart(w, t), now: t, kind: k, model })])),
      ])
    ) as Snapshot["summary"];
    return {
      rev,
      now: t,
      model,
      price: PRICES[model] ?? null,
      recent: list.slice(-RECENT_FULL).reverse(),
      points: list.map((r) => ({
        id: r.id,
        kind: r.kind,
        status: r.status,
        startedAt: r.startedAt,
        durationMs: r.durationMs ?? null,
        split: r.split ?? null,
      })),
      summary,
      kept: { runs: list.length, max: MAX_RUNS, since: list[0]?.startedAt ?? null },
    };
  }

  return { start, refused, snapshot, flush, rev: () => rev };
}

// ── tokens ───────────────────────────────────────────────────

// The token counts live inside the curator (lc/curator-lc.ts) and leave it
// only as its one log line per run. Which run wrote a line is known from the
// async context it was logged in: the route runs the curator inside
// `inRun(observer, …)`, the logbook calls its listeners synchronously from
// console.log, so `tapTokens` (a logbook listener) reads the observer of the
// run that is logging — exact under any number of concurrent runs, where
// matching lines to runs by time would not be.
const runContext = new AsyncLocalStorage<Observer>();

function inRun<T>(observer: Observer, fn: () => Promise<T>): Promise<T> {
  return runContext.run(observer, fn);
}

function tapTokens(entry: { msg?: unknown }): void {
  try {
    const t = parseRunSummary(String(entry?.msg ?? ""));
    if (t) runContext.getStore()?.tokens(t);
  } catch {
    // a log line must never be the reason a run fails
  }
}

// A hand-edited or half-written file reads as "no such run", never as NaN.
function sanitize(raw: unknown): RunRecord | null {
  const r = obj(raw);
  const startedAt = num(r.startedAt);
  if (typeof r.id !== "string" || startedAt === undefined) return null;
  const status: RunStatus = ["running", "done", "failed", "stopped", "interrupted"].includes(r.status as string)
    ? (r.status as RunStatus)
    : "interrupted";
  const out: RunRecord = {
    id: r.id.slice(0, 32),
    kind: r.kind === "refine" ? "refine" : "new",
    startedAt,
    status,
    lastAt: num(r.lastAt) ?? 0,
    prompt: String(r.prompt ?? "").slice(0, MAX_PROMPT_CHARS),
    calls: (Array.isArray(r.calls) ? r.calls : [])
      .slice(0, MAX_CALLS)
      .filter((c: unknown) => num(obj(c).n) !== undefined && num(obj(c).at) !== undefined) as CallRec[],
    searches: (Array.isArray(r.searches) ? r.searches : [])
      .slice(0, MAX_SEARCHES)
      .filter((s: unknown) => num(obj(s).id) !== undefined && num(obj(s).at) !== undefined)
      .map((s: SearchRec) => ({ ...s, query: String(s.query ?? "").slice(0, MAX_QUERY_CHARS) })),
    searchCount: num(r.searchCount) ?? 0,
    written: num(r.written) ?? 0,
    checked: num(r.checked) ?? 0,
    verified: num(r.verified) ?? 0,
  };
  if (typeof r.code === "string") out.code = r.code.slice(0, 32);
  if (r.phase === "seed" || r.phase === "curate" || r.phase === "check") out.phase = r.phase;
  for (const k of ["durationMs", "checkAt", "checkMs", "tokensIn", "tokensOut"] as const) {
    const v = num(r[k]);
    if (v !== undefined) out[k] = v;
  }
  out.split = splitOf(out);
  return out;
}

export type { RunRecord, RunKind, RunStatus, Refusal, Summary, Snapshot, Split, Observer, Window, KindFilter, Dist };
export {
  makeRunsBook,
  summarize,
  percentile,
  unionMs,
  splitOf,
  costOf,
  parseRunSummary,
  inRun,
  tapTokens,
  windowStart,
  PRICES,
  MAX_RUNS,
  MAX_PROMPT_CHARS,
  MAX_SEARCHES,
  RECENT_FULL,
};
