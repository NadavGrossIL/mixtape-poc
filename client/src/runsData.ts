// The runs page's pure half: formatting, the shared time axis, filtering and
// the words for each failure code. No React, no DOM, `.ts` on internal
// imports, so server/test/runsData.test.ts can run it under node:test.
// The numbers themselves are computed once, on the server (runsBook.ts);
// nothing here aggregates.

import type {
  BookCall,
  BookRun,
  BookRunStatus,
  BookSearch,
  RefusalCode,
  RunFailureCode,
  RunPhase,
  RunsKindFilter,
  RunsWindow,
} from "./types.ts";

// ── formatting ───────────────────────────────────────────────

// seconds with one decimal under a minute, "1 m 12 s" above it
function fmtSec(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

// a short duration where seconds would read as 0.0: "180 ms"
function fmtMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return fmtSec(ms);
}

function fmtPct(x: number | null | undefined, digits = 0): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return "—";
  return `${(x * 100).toFixed(digits)}%`;
}

// dollars to the cent above a dime, to a tenth of a cent below it
function fmtUsd(x: number | null | undefined): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return "—";
  if (x >= 0.1) return `$${x.toFixed(2)}`;
  return `$${x.toFixed(3)}`;
}

function fmtTokens(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return n >= 10_000 ? `${(n / 1000).toFixed(1)}k` : n.toLocaleString("en-US");
}

// wall-clock time in the viewer's zone, 24 h: "14:05"
function clock(epochMs: number): string {
  const d = new Date(epochMs);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

// "3 min ago", for the live line and the failure list
function ago(ms: number): string {
  if (ms < 10_000) return "just now";
  if (ms < 60_000) return `${Math.floor(ms / 1000)} s ago`;
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)} min ago`;
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)} h ago`;
  return `${Math.floor(ms / 86_400_000)} d ago`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// Linear-interpolated percentile, the server's own rule (runsBook.ts).
function percentile(xs: number[], p: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const i = (s.length - 1) * p;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return s[lo]! + (s[hi]! - s[lo]!) * (i - lo);
}

// ── the shared axis ──────────────────────────────────────────

// The waterfall's one clock: seconds since each run started, a FIXED
// 0–60 s, so a row's length means the same thing on every visit. Runs
// typically take 20–40 s; a longer one (the curator's limit is 6 minutes)
// stops at the edge, where an axis-break mark says it went on, with its true
// duration in Took beside it, instead of squashing every other row to make
// room for it (Stage 3, item 15).
const AXIS_MS = 60_000;
const AXIS_TICKS = [0, 10_000, 20_000, 30_000, 40_000, 50_000, 60_000];

// 0..1 along the axis, clamped
function xOf(ms: number, domain = AXIS_MS): number {
  return Math.max(0, Math.min(1, ms / domain));
}

// Clean ticks for a chart whose domain is its own data: 0 to the max,
// rounded up to a step of 1, 2, 5 or 10 seconds, ~4–7 ticks.
function niceTicks(maxMs: number): { domain: number; ticks: number[] } {
  const max = Math.max(1000, maxMs);
  const steps = [500, 1000, 2000, 5000, 10_000, 20_000, 30_000, 60_000, 120_000];
  const step = steps.find((s) => max / s <= 6) ?? 120_000;
  const domain = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let t = 0; t <= domain + 1; t += step) ticks.push(t);
  return { domain, ticks };
}

function tickLabel(ms: number): string {
  return ms % 1000 === 0 ? `${ms / 1000}` : (ms / 1000).toFixed(1);
}

// ── a run, read for display ──────────────────────────────────

// How long the run has taken: its duration once it ended, else up to `now`
// (the server's clock, advanced locally between polls).
function elapsedOf(r: BookRun, now: number): number {
  return r.durationMs ?? Math.max(r.lastAt, now - r.startedAt);
}

// Searches go two at a time; put each on the first of two slots that is
// free when it starts, so the detail view draws them without overlap.
function searchSlots(searches: BookSearch[]): { s: BookSearch; slot: number }[] {
  const free = [-Infinity, -Infinity];
  return [...searches]
    .sort((a, b) => a.at - b.at || a.id - b.id)
    .map((s) => {
      const end = s.at + (s.ms ?? 0);
      let slot = free.findIndex((f) => f <= s.at);
      if (slot < 0) slot = free[0]! <= free[1]! ? 0 : 1;
      free[slot] = end;
      return { s, slot };
    });
}

// what the run is doing right now, for a running row
function liveStep(r: BookRun): string {
  if (r.checkAt !== undefined) return `checking ${r.checked} of ${r.written}`;
  const open = r.calls.find((c) => c.ms === undefined);
  if (open) return `round ${open.n}`;
  const searching = r.searches.filter((s) => s.ms === undefined).length;
  if (searching) return `${plural(searching, "search", "searches")}`;
  return r.calls.length ? `after round ${r.calls.at(-1)!.n}` : "starting";
}

const STATUS_LABEL: Record<BookRunStatus, string> = {
  running: "Running",
  done: "Card",
  failed: "Failed",
  stopped: "Stopped",
  interrupted: "Cut off",
};

// The status is never colour alone: each has a glyph and a word.
// (drawn by CSS from data-status, so every shape is the same size whatever
// the font; this text is what a copy-paste or a screen reader without CSS gets)
const STATUS_GLYPH: Record<BookRunStatus, string> = {
  running: "○",
  done: "●",
  failed: "✕",
  stopped: "■",
  interrupted: "✕",
};

// the result column's title for a run that is not a failure (a failure's
// title is its cause sentence, causeOf)
export function glossOf(result: string): string | undefined {
  const round = /^round (\d+)$/.exec(result);
  if (round) return `The agent's thinking round ${round[1]}, still running`;
  if (result.includes("◐")) return "A card where Spotify found only some of the songs";
  if (result.includes("✓")) return "A card where Spotify found every song";
  return undefined;
}

// a finished card where the check found fewer songs than it checked
export function isPartial(r: Pick<BookRun, "status" | "verified" | "checked">): boolean {
  return r.status === "done" && typeof r.checked === "number" && typeof r.verified === "number" && r.verified < r.checked;
}

// The headline success rate (edit pass, 2026-11-30): cards where Spotify
// found every song, out of the finished runs (failed and cut off included,
// the visitor's stops not). Counted from the kept runs alone, numerator and
// denominator both, so the rate is honest even when the window holds more
// runs than the snapshot sends in full; `n` says how many it rests on.
function fullCardRate(
  runs: Pick<BookRun, "status" | "verified" | "checked" | "startedAt" | "kind">[],
  from: number,
  kind: RunsKindFilter
): { rate: number | null; n: number } {
  let n = 0;
  let full = 0;
  for (const r of runs) {
    if (r.startedAt < from || (kind !== "all" && r.kind !== kind)) continue;
    if (r.status === "running" || r.status === "stopped") continue;
    n++;
    if (r.status === "done" && !isPartial(r)) full++;
  }
  return { rate: n ? full / n : null, n };
}

// Plain words for every code the page can be handed (Stage 3, item 16: no
// raw code anywhere on the page, the hover titles and the screen reader's
// row line included). Typed over both unions, so a new code in types.ts
// fails the typecheck here until it has words. A code the map still doesn't
// know (an older or newer server) reads as words, never as itself.
type KnownCode = RunFailureCode | RefusalCode | "interrupted";
const RESULT_WORDS: Record<KnownCode, string> = {
  "curator-busy": "Anthropic rate-limiting",
  "curator-offline": "Model unreachable",
  "no-card": "No card passed check",
  quota: "Spotify quota ran out",
  deadline: "Over 6-minute limit",
  "seed-unreadable": "Seed playlist unreadable",
  "spotify-auth": "Spotify not connected",
  interrupted: "Server restarted",
  failed: "Other error",
  // refused before a run started
  invalid: "Request not valid",
  locked: "Site locked",
  "cross-site": "Cross-site request",
  "cap-mixtape": "Guest's new-mixtape cap",
  "cap-refine": "Guest's refine cap",
  "cap-replace": "Guest's replace cap",
  "cap-account": "Account's daily cap",
  "cap-network": "Network's daily cap",
  "cap-everyone": "All-guests daily cap",
  "cap-save": "Daily save cap",
};
const UNKNOWN_WORDS = "Unlisted cause";

function wordsOfCode(code: string | null | undefined): string {
  if (!code) return RESULT_WORDS.failed;
  return Object.hasOwn(RESULT_WORDS, code) ? RESULT_WORDS[code as KnownCode] : UNKNOWN_WORDS;
}

// A failure leads with a few words that fit the column; its title is the
// cause sentence. Done, stopped and running rows already read as words, so
// they pass through resultOf unchanged.
function resultWordsOf(r: BookRun): { text: string; title: string } {
  const raw = resultOf(r);
  if (r.status !== "failed" && r.status !== "interrupted") {
    return { text: raw, title: glossOf(raw) ?? raw };
  }
  const code = r.code ?? (r.status === "interrupted" ? "interrupted" : "failed");
  return { text: wordsOfCode(code), title: causeOf(code) };
}

// where in the run it broke, in words (RunDetail's cause line)
const PHASE_WORDS: Record<RunPhase, string> = {
  seed: "reading the seed playlist",
  curate: "the curator's rounds",
  check: "the check on Spotify",
};
function phaseWordsOf(phase: string | null | undefined): string | null {
  if (!phase) return null;
  return Object.hasOwn(PHASE_WORDS, phase) ? PHASE_WORDS[phase as RunPhase] : null;
}

// The right-hand result column: what came of it, in a few characters.
function resultOf(r: BookRun): string {
  if (r.status === "running") return liveStep(r);
  // a card with songs Spotify couldn't find is partial, not the same ✓ as a
  // full one (panel round 4)
  if (r.status === "done") {
    const mark = isPartial(r) ? "◐" : "✓";
    return r.kind === "refine" ? `${r.verified}/${r.checked} new ${mark}` : `${r.verified}/${r.checked} ${mark}`;
  }
  if (r.status === "stopped") return "visitor left";
  return r.code ?? "failed";
}

// Model / Spotify / check for a finished run, or as far as it has got.
function partsOf(r: BookRun, now: number) {
  if (r.split) return r.split;
  const modelMs = r.calls.reduce((a, c) => a + (c.ms ?? Math.max(0, now - r.startedAt - c.at)), 0);
  // the union of the search intervals: two run at once, so a sum would
  // count the overlap twice (runsBook.ts splitOf, same rule)
  let searchMs = 0;
  let end = -Infinity;
  for (const s of [...r.searches].sort((a, b) => a.at - b.at)) {
    const e = s.at + (s.ms ?? 0);
    searchMs += Math.max(0, e - Math.max(s.at, end));
    end = Math.max(end, e);
  }
  return { modelMs, searchMs, checkMs: r.checkMs ?? 0, otherMs: 0 };
}

// The estimate for one run at the snapshot's list price (runsBook.ts PRICES).
function runCost(r: Pick<BookRun, "tokensIn" | "tokensOut">, price: { inputPerMTok: number; outputPerMTok: number } | null): number | null {
  if (!price || r.tokensIn === undefined) return null;
  return (r.tokensIn * price.inputPerMTok + (r.tokensOut ?? 0) * price.outputPerMTok) / 1e6;
}

// One line a screen reader (and the hover readout) can say about a row.
function rowSummary(r: BookRun, now: number): string {
  const p = partsOf(r, now);
  const bits = [
    `${r.kind === "new" ? "New mixtape" : "Refine"}, started ${clock(r.startedAt)}`,
    `${STATUS_LABEL[r.status].toLowerCase()}${r.code ? `: ${wordsOfCode(r.code)}` : ""}`,
    `${fmtSec(elapsedOf(r, now))}${r.status === "running" ? " so far" : ""}`,
    `model ${fmtSec(p.modelMs)}`,
    `Spotify ${fmtSec(p.searchMs + p.checkMs)}`,
    plural(r.calls.length, "round"),
    plural(r.searchCount, "search", "searches"),
  ];
  if (r.checked) bits.push(`${r.verified} of ${r.checked} checked songs found`);
  return bits.join(", ");
}

// ── filters ──────────────────────────────────────────────────

type StatusFilter = "all" | "running" | "done" | "failed" | "stopped";
type SortKey = "newest" | "slowest";

// failed + interrupted read as one "failed" filter, as on the server
function statusGroup(s: BookRunStatus): Exclude<StatusFilter, "all"> {
  return s === "interrupted" ? "failed" : s;
}

const WAVE_ROWS = 40;
// runsBook.ts RECENT_FULL: how many runs the snapshot sends in full
const RECENT_FULL = 60;

function windowStartOf(w: RunsWindow, now: number): number {
  if (w === "hour") return now - 3_600_000;
  if (w === "today") {
    const d = new Date(now);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  }
  return 0;
}

// `only`: the runs one "Needs a look" item names (attention below); when set
// it replaces the status filter, applied before the 40-row cut.
function waterfallRows(
  runs: BookRun[],
  {
    window,
    kind,
    status,
    sort,
    now,
    only = null,
  }: { window: RunsWindow; kind: RunsKindFilter; status: StatusFilter; sort: SortKey; now: number; only?: ReadonlySet<string> | null }
): { rows: BookRun[]; matching: number; counts: Record<StatusFilter, number> } {
  const since = windowStartOf(window, now);
  const scoped = runs.filter((r) => r.startedAt >= since && (kind === "all" || r.kind === kind));
  const counts: Record<StatusFilter, number> = { all: scoped.length, running: 0, done: 0, failed: 0, stopped: 0 };
  for (const r of scoped) counts[statusGroup(r.status)]++;
  const picked = only
    ? scoped.filter((r) => only.has(r.id))
    : scoped.filter((r) => status === "all" || statusGroup(r.status) === status);
  const ordered =
    sort === "slowest"
      ? [...picked].sort((a, b) => elapsedOf(b, now) - elapsedOf(a, now))
      : [...picked].sort((a, b) => b.startedAt - a.startedAt);
  return { rows: ordered.slice(0, WAVE_ROWS), matching: picked.length, counts };
}

// ── "Should I act?" (the verdict at the top of the page) ─────
//
// Read from the kept runs in the chosen window and kind, the same runs the
// fleet draws, so "Show these 3 runs" always shows exactly 3. The rules:
//   - a failure on our side, grouped by cause, raises an item when 2 or more
//     share the cause, or the most recent finished run failed with it;
//   - the Spotify quota running out, or a run passing the 6-minute limit,
//     raises one even once;
//   - a run still going after longer than any card in the window took
//     (the window's slowest card, the server's own number) raises one,
//     unless the page has stopped updating (its clock would lie).
// Never raised: the visitor stopping a run, the daily caps (refusals, not
// runs), a seed playlist the visitor's link couldn't open (the visitor's
// input), and a server restart (the owner's own redeploy, as a rule).
// Ordered by how many visitors it blocks: quota and the model's key first,
// then the rest by count; at most three.

type AttentionItem = {
  key: string; // the cause's code, or "hung"
  what: string; // a few words, never a raw code
  ids: string[]; // newest first; n is ids.length
  lastAt: number; // the newest one's start
  note: string | null; // the owner's action, only where it is certainly true
};
type Attention =
  | { kind: "act"; items: AttentionItem[] }
  | { kind: "quiet"; lastFailure: { at: number; what: string } | null };

const NOT_OURS = new Set(["seed-unreadable", "interrupted"]);
const EVEN_ONCE = new Set(["quota", "deadline"]);
const BLOCKS_ALL: Record<string, number> = { quota: 0, "curator-offline": 0, "spotify-auth": 0 };
const MAX_ITEMS = 3;

function codeOf(r: Pick<BookRun, "status" | "code">): string {
  return r.code ?? (r.status === "interrupted" ? "interrupted" : "failed");
}
const endOf = (r: BookRun) => r.startedAt + (r.durationMs ?? r.lastAt);

function attention(
  runs: BookRun[],
  {
    window,
    kind,
    now,
    slowestCardMs,
    live,
  }: { window: RunsWindow; kind: RunsKindFilter; now: number; slowestCardMs: number | null; live: boolean }
): Attention {
  const since = windowStartOf(window, now);
  const scoped = runs
    .filter((r) => r.startedAt >= since && (kind === "all" || r.kind === kind))
    .sort((a, b) => b.startedAt - a.startedAt);
  const ours = scoped.filter((r) => (r.status === "failed" || r.status === "interrupted") && !NOT_OURS.has(codeOf(r)));
  const finished = scoped.filter((r) => r.status !== "running" && r.status !== "stopped");
  const latest = finished.reduce<BookRun | null>((a, r) => (!a || endOf(r) > endOf(a) ? r : a), null);
  const latestCode = latest && (latest.status === "failed" || latest.status === "interrupted") ? codeOf(latest) : null;

  const byCode = new Map<string, BookRun[]>();
  for (const r of ours) byCode.set(codeOf(r), [...(byCode.get(codeOf(r)) ?? []), r]);

  const items: (AttentionItem & { rank: number })[] = [];
  for (const [code, rs] of byCode) {
    if (!(rs.length >= 2 || EVEN_ONCE.has(code) || code === latestCode)) continue;
    let note: string | null = null;
    if (code === "quota") {
      const cardSince = scoped.some((r) => r.status === "done" && r.startedAt > rs[0]!.startedAt);
      note = cardSince
        ? "Cards have come back since."
        : "Searches stay blocked for everyone until Spotify resets it; nothing to do but wait.";
    } else if (code === "curator-offline") note = "Check the Anthropic key and the credit balance.";
    items.push({
      key: code,
      what: wordsOfCode(code),
      ids: rs.map((r) => r.id),
      lastAt: rs[0]!.startedAt,
      note,
      // a blocker that cards have since come back from ranks as any other
      rank: note === "Cards have come back since." ? 1 : (BLOCKS_ALL[code] ?? 1),
    });
  }
  if (live && slowestCardMs !== null) {
    const hung = scoped.filter((r) => r.status === "running" && now - r.startedAt > slowestCardMs);
    if (hung.length)
      items.push({
        key: "hung",
        what: `Running longer than any card took (slowest ${fmtSec(slowestCardMs)})`,
        ids: hung.map((r) => r.id),
        lastAt: hung[0]!.startedAt,
        note: null,
        rank: 2,
      });
  }
  if (items.length) {
    items.sort((a, b) => a.rank - b.rank || b.ids.length - a.ids.length || b.lastAt - a.lastAt);
    return { kind: "act", items: items.slice(0, MAX_ITEMS).map(({ rank: _rank, ...it }) => it) };
  }
  const last = ours[0];
  return { kind: "quiet", lastFailure: last ? { at: last.startedAt, what: wordsOfCode(codeOf(last)) } : null };
}

// the item's one line: "Anthropic rate-limiting · 3 runs · last at 16:07"
function attentionLine(it: AttentionItem): string {
  return `${it.what} · ${plural(it.ids.length, "run")} · ${it.key === "hung" ? "started" : "last at"} ${clock(it.lastAt)}`;
}

function quietLine(a: Extract<Attention, { kind: "quiet" }>): string {
  return a.lastFailure
    ? `Nothing needs you. Last failure ${clock(a.lastFailure.at)} (${a.lastFailure.what}).`
    : "Nothing needs you. No failures on our side in this window.";
}

// ── words ────────────────────────────────────────────────────

// One line per cause (server/failureCode.ts), in the owner's terms.
const CAUSES: Record<KnownCode, string> = {
  quota: "Spotify's daily search quota for the app ran out.",
  "curator-offline": "Anthropic refused the key, or the account is out of credit.",
  "curator-busy": "Anthropic was rate-limiting or overloaded.",
  deadline: "The run passed the curator's 6-minute limit.",
  "no-card": "The curator ended without a card the check accepted.",
  "seed-unreadable": "The “in the spirit of” playlist could not be read.",
  "spotify-auth": "Spotify answered 401: the reading account is not connected.",
  interrupted: "The server restarted while the run was going.",
  failed: "Something else broke; the server log has the detail.",
  // refused before a run started (runCaps.ts, routes/runs.ts)
  "cap-mixtape": "A guest's daily new-mixtape allowance was used up.",
  "cap-refine": "A guest's daily refine allowance was used up.",
  "cap-replace": "A guest's daily replace allowance was used up.",
  "cap-account": "A connected account's daily total was reached.",
  "cap-network": "One network's daily total was reached.",
  "cap-everyone": "The all-guests daily total was reached.",
  "cap-save": "The daily cap on saving playlists was reached.",
  invalid: "The request was malformed and turned away.",
  locked: "The site was locked and the visitor had not passed the gate.",
  "cross-site": "A request from another site was turned away.",
};

function causeOf(code: string | null | undefined): string {
  if (code && Object.hasOwn(CAUSES, code)) return CAUSES[code as KnownCode];
  return CAUSES.failed;
}

const OUTCOME_LABEL: Record<string, string> = {
  results: "Answered",
  "repeat-cap": "Repeat limit",
  budget: "Search allowance",
  failed: "Spotify error",
  quota: "Quota gone",
};
// a search outcome in words, never the raw outcome
function outcomeWordsOf(outcome: string): string {
  return Object.hasOwn(OUTCOME_LABEL, outcome) ? OUTCOME_LABEL[outcome]! : "Other answer";
}

// ── the waterfall's marks (Stage 3, item 14: one meaning per mark) ──

// A thinking round, read once for both drawings (the fleet row and the
// detail trace), so they can never disagree:
//   done      answered                       solid ink
//   live      still going (run running)      light ink, dark leading edge
//   cut       the visitor stopped mid-round  light ink, square end
//   error     the call threw                 ink outline, hollow
//   noanswer  the run failed before it answered (timed out, server restart)
//                                            dashed ink outline, hollow
type CallMark = "done" | "live" | "cut" | "error" | "noanswer";
function callMarkOf(c: Pick<BookCall, "ms" | "failed">, status: BookRunStatus): CallMark {
  if (c.failed) return "error";
  if (c.ms !== undefined) return "done";
  if (status === "running") return "live";
  if (status === "stopped") return "cut";
  return "noanswer";
}

type SearchMark = "search" | "cached" | "refused";
function searchMarkOf(s: Pick<BookSearch, "cached" | "outcome">): SearchMark {
  if (s.outcome && s.outcome !== "results") return "refused";
  return s.cached ? "cached" : "search";
}

type Span = { x0: number; x1: number };
type RowMarks = {
  calls: (Span & { n: number; mark: CallMark })[];
  searches: (Span & { id: number; mark: SearchMark })[];
  check: Span | null;
  // where the run ended, for a ✕ or ■ drawn there (inside the axis only)
  end: { x: number; glyph: "failed" | "stopped" } | null;
  now: number | null;
  // ran past the axis: the row ends in a break mark, not a clipped bar
  over: boolean;
};

// Every mark of one fleet row, in axis fractions (0..1). A mark that starts
// past the axis is left out (it used to pile up as a sliver at the edge);
// one that runs past it stops at the edge, where the break mark sits.
function rowMarks(r: BookRun, now: number, domain = AXIS_MS): RowMarks {
  const total = elapsedOf(r, now);
  const live = r.status === "running";
  const since = now - r.startedAt;
  const upTo = live ? since : total;
  const span = (at: number, ms: number): Span | null => {
    if (!Number.isFinite(at) || at >= domain) return null;
    const x0 = xOf(at, domain);
    return { x0, x1: Math.max(x0, xOf(at + (Number.isFinite(ms) ? Math.max(0, ms) : 0), domain)) };
  };
  const calls: RowMarks["calls"] = [];
  for (const c of r.calls) {
    const sp = span(c.at, c.ms ?? upTo - c.at);
    if (sp) calls.push({ ...sp, n: c.n, mark: callMarkOf(c, r.status) });
  }
  const searches: RowMarks["searches"] = [];
  for (const s of r.searches) {
    const sp = span(s.at, s.ms ?? (live ? since - s.at : 0));
    if (sp) searches.push({ ...sp, id: s.id, mark: searchMarkOf(s) });
  }
  const check = r.checkAt !== undefined ? span(r.checkAt, r.checkMs ?? since - r.checkAt) : null;
  const over = total > domain;
  const ended = r.status === "failed" || r.status === "interrupted" ? "failed" : r.status === "stopped" ? "stopped" : null;
  return {
    calls,
    searches,
    check,
    end: ended && !over ? { x: xOf(total, domain), glyph: ended } : null,
    now: live && !over ? xOf(total, domain) : null,
    over,
  };
}

// The fleet's key: exactly the marks the rows on screen carry, in one
// fixed order. The status glyphs (● ○ ✕ ■) are keyed by the filter chips,
// which carry the same glyph beside the same word.
type LegendKey = `call-${CallMark}` | SearchMark | "check" | "over";
const LEGEND_ORDER: LegendKey[] = [
  "call-done",
  "call-live",
  "call-cut",
  "call-error",
  "call-noanswer",
  "search",
  "cached",
  "refused",
  "check",
  "over",
];
// `group` is the lane the mark lives in: the lane's plain mark is named for
// the lane ("Thinking", "Search") and its variants follow it in a word or
// two, so the key stays one row.
type LegendGroup = "Thinking" | "Search" | null;
const LEGEND: Record<LegendKey, { group: LegendGroup; label: string; title: string }> = {
  "call-done": { group: "Thinking", label: "Thinking", title: "A model call that answered: the agent thinking" },
  "call-live": {
    group: "Thinking",
    label: "in flight",
    title: "A model call still waiting for its answer; the dark edge is now",
  },
  "call-cut": { group: "Thinking", label: "stopped", title: "A model call cut off when the visitor stopped the run" },
  "call-error": { group: "Thinking", label: "errored", title: "A model call that threw an error" },
  "call-noanswer": {
    group: "Thinking",
    label: "no answer",
    title: "A model call that never answered before the run failed: it timed out or the server restarted",
  },
  search: { group: "Search", label: "Search", title: "A Spotify search, asked live" },
  cached: { group: "Search", label: "cached", title: "A search answered from the server's cache; Spotify not asked again" },
  refused: {
    group: "Search",
    label: "no result",
    title: "A search that brought back nothing to use: turned down (repeat limit, search allowance) or refused by Spotify (error, quota)",
  },
  check: { group: null, label: "Check", title: "The final check that every song is on Spotify" },
  over: { group: null, label: "Past 60 s", title: "The run took longer than the axis; its true time is in Took" },
};

function legendOf(rows: BookRun[], now: number): LegendKey[] {
  const seen = new Set<LegendKey>();
  for (const r of rows) {
    const m = rowMarks(r, now);
    for (const c of m.calls) seen.add(`call-${c.mark}`);
    for (const s of m.searches) seen.add(s.mark);
    if (m.check) seen.add("check");
    if (m.over) seen.add("over");
  }
  return LEGEND_ORDER.filter((k) => seen.has(k));
}

const WINDOW_LABEL: Record<RunsWindow, string> = {
  hour: "Last hour",
  today: "Today (UTC)",
  all: "All kept",
};

export type { StatusFilter, SortKey, CallMark, SearchMark, RowMarks, LegendKey, Attention, AttentionItem };
export {
  fmtSec,
  fmtMs,
  fmtPct,
  fmtUsd,
  fmtTokens,
  clock,
  ago,
  plural,
  percentile,
  AXIS_MS,
  AXIS_TICKS,
  xOf,
  niceTicks,
  tickLabel,
  elapsedOf,
  searchSlots,
  liveStep,
  STATUS_LABEL,
  STATUS_GLYPH,
  resultOf,
  resultWordsOf,
  wordsOfCode,
  phaseWordsOf,
  outcomeWordsOf,
  callMarkOf,
  searchMarkOf,
  rowMarks,
  legendOf,
  LEGEND,
  attention,
  attentionLine,
  quietLine,
  fullCardRate,
  partsOf,
  runCost,
  rowSummary,
  statusGroup,
  waterfallRows,
  windowStartOf,
  WAVE_ROWS,
  RECENT_FULL,
  causeOf,
  OUTCOME_LABEL,
  WINDOW_LABEL,
};
