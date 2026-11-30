// The runs page's pure half: formatting, the shared time axis, filtering and
// the words for each failure code. No React, no DOM, `.ts` on internal
// imports, so server/test/runsData.test.ts can run it under node:test.
// The numbers themselves are computed once, on the server (runsBook.ts);
// nothing here aggregates.

import type { BookRun, BookRunStatus, BookSearch, RunsKindFilter, RunsWindow } from "./types.ts";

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
// typically take 20–40 s; a longer one (the curator's limit is 6 minutes) is
// clipped at the edge with its true duration beside it, instead of
// squashing every other row to make room for it.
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

// the operator's words in plain English, for the fleet's result column's
// title (panel round 5: the glossary moved behind a disclosure)
export function glossOf(result: string): string | undefined {
  const round = /^round (\d+)$/.exec(result);
  if (round) return `The agent's thinking round ${round[1]}, still running`;
  if (result.includes("◐")) return "A card where Spotify found only some of the songs";
  const G: Record<string, string> = {
    "curator-busy": "Anthropic was overloaded or rate-limiting",
    "curator-offline": "The model could not be reached (our side)",
    "no-card": "It ended without a card the check accepted",
    quota: "Spotify's daily search limit ran out",
    deadline: "Past the 6-minute limit",
  };
  return G[result];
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

// Plain words for the result column (edit pass, 2026-11-30): never a raw
// code alone. A failure leads with a few words that fit the column; the
// code and the full gloss go in `title`. Done, stopped and running rows
// already read as words, so they pass through resultOf unchanged.
const RESULT_WORDS: Record<string, string> = {
  "curator-busy": "Anthropic rate-limiting",
  "curator-offline": "Model unreachable",
  "no-card": "No card passed check",
  quota: "Spotify quota ran out",
  deadline: "Over 6-minute limit",
  "seed-unreadable": "Seed playlist unreadable",
  "spotify-auth": "Spotify not connected",
  interrupted: "Server restarted",
};

function resultWordsOf(r: BookRun): { text: string; title: string } {
  const raw = resultOf(r);
  if (r.status !== "failed" && r.status !== "interrupted") {
    return { text: raw, title: glossOf(raw) ?? raw };
  }
  const code = r.code ?? (r.status === "interrupted" ? "interrupted" : "failed");
  const text = RESULT_WORDS[code] ?? "Failed";
  const gloss = glossOf(code) ?? causeOf(code).replace(/\.$/, "");
  return { text, title: `${gloss} (${code})` };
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
function runCost(r: BookRun, price: { inputPerMTok: number; outputPerMTok: number } | null): number | null {
  if (!price || r.tokensIn === undefined) return null;
  return (r.tokensIn * price.inputPerMTok + (r.tokensOut ?? 0) * price.outputPerMTok) / 1e6;
}

// One line a screen reader (and the hover readout) can say about a row.
function rowSummary(r: BookRun, now: number): string {
  const p = partsOf(r, now);
  const bits = [
    `${r.kind === "new" ? "New mixtape" : "Refine"}, started ${clock(r.startedAt)}`,
    `${STATUS_LABEL[r.status].toLowerCase()}${r.code ? ` (${r.code})` : ""}`,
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

function waterfallRows(
  runs: BookRun[],
  { window, kind, status, sort, now }: { window: RunsWindow; kind: RunsKindFilter; status: StatusFilter; sort: SortKey; now: number }
): { rows: BookRun[]; matching: number; counts: Record<StatusFilter, number> } {
  const since = windowStartOf(window, now);
  const scoped = runs.filter((r) => r.startedAt >= since && (kind === "all" || r.kind === kind));
  const counts: Record<StatusFilter, number> = { all: scoped.length, running: 0, done: 0, failed: 0, stopped: 0 };
  for (const r of scoped) counts[statusGroup(r.status)]++;
  const picked = scoped.filter((r) => status === "all" || statusGroup(r.status) === status);
  const ordered =
    sort === "slowest"
      ? [...picked].sort((a, b) => elapsedOf(b, now) - elapsedOf(a, now))
      : [...picked].sort((a, b) => b.startedAt - a.startedAt);
  return { rows: ordered.slice(0, WAVE_ROWS), matching: picked.length, counts };
}

// ── words ────────────────────────────────────────────────────

// One line per cause (server/failureCode.ts), in the owner's terms.
const CAUSES: Record<string, string> = {
  quota: "Spotify's daily search quota for the app ran out.",
  "curator-offline": "Anthropic refused the key, or the account is out of credit.",
  "curator-busy": "Anthropic was rate-limiting or overloaded.",
  deadline: "The run passed the curator's 6-minute limit.",
  "no-card": "The curator ended without a card the check accepted.",
  "seed-unreadable": "The “in the spirit of” playlist could not be read.",
  "spotify-auth": "Spotify answered 401: the reading account is not connected.",
  interrupted: "The server restarted while the run was going.",
  failed: "Something else broke; the server log has the detail.",
  // refused before a run started (runCaps.ts, index.ts)
  "cap-mixtape": "A guest's daily new-mixtape allowance was used up.",
  "cap-refine": "A guest's daily refine allowance was used up.",
  "cap-replace": "A guest's daily replace allowance was used up.",
  "cap-account": "A connected account's daily total was reached.",
  "cap-network": "One network's daily total was reached.",
  "cap-everyone": "The all-guests daily total was reached.",
};

function causeOf(code: string): string {
  return CAUSES[code] ?? CAUSES.failed!;
}

const OUTCOME_LABEL: Record<string, string> = {
  results: "Answered",
  "repeat-cap": "Repeat limit",
  budget: "Search allowance",
  failed: "Spotify error",
  quota: "Quota gone",
};

const WINDOW_LABEL: Record<RunsWindow, string> = {
  hour: "Last hour",
  today: "Today (UTC)",
  all: "All kept",
};

// the sparkline's bucket width, said plainly: "5 min", "2 h"
function bucketLabel(ms: number): string {
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min`;
  const h = ms / 3_600_000;
  return `${Number.isInteger(h) ? h : h.toFixed(1)} h`;
}

export type { StatusFilter, SortKey };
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
  bucketLabel,
};
