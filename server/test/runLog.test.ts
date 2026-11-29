// The run log (client/src/runLog.ts, 2026-11-29): one run on one clock.
// Server `at` places an event; skew = min(arrival − at) places the rest; the
// live "now" is never left of a mark; the total is that "now" at the end, so
// the frozen clock and the total cannot disagree (the "0:26 vs 25s" bug).
// Repeats are kept; phases are tenths that add up to the total; the trace's
// scale, ticks and check bundle follow the design spec's rules; the keyboard
// steps through events in drawn order; and each song's source is worded as
// the spec's table says, claiming nothing the server did not send.

import test from "node:test";
import assert from "node:assert";
import {
  type RunLog,
  type RunLogEvent,
  defaultReadout,
  domainFor,
  eventOrder,
  formatClock,
  formatSeconds,
  lastMarkAt,
  layoutTrace,
  liveNow,
  mentions,
  newRunLog,
  phaseTenths,
  provenanceOf,
  runLogReducer,
  ticksFor,
  yieldsOf,
} from "../../client/src/runLog.ts";
import type { RunTrace } from "../../client/src/types.ts";

const play = (log: RunLog, events: RunLogEvent[]) => events.reduce(runLogReducer, log);
const make = () => newRunLog("make", 1, "songs for cooking dinner");

// A typical run, server clock + a 120ms network lag on every event; the
// first search answers 0.7s after the request.
const LAG = 120;
const typical = (): RunLog =>
  play(make(), [
    { type: "curating", arrival: 300 },
    { type: "search", id: 1, query: "Toro y Moi", at: 800, arrival: 800 + LAG },
    { type: "search", id: 2, query: "Earth Wind Fire September", at: 810, arrival: 810 + LAG },
    { type: "search", id: 3, query: "Earth Wind Fire September", at: 820, arrival: 820 + LAG },
    { type: "searched", id: 2, outcome: "results", cached: false, count: 10, ms: 900, at: 1710, arrival: 1710 + LAG },
    { type: "searched", id: 1, outcome: "results", cached: true, count: 10, ms: 1000, at: 1800, arrival: 1800 + LAG },
    { type: "searched", id: 3, outcome: "budget", cached: false, ms: 1100, at: 1920, arrival: 1920 + LAG },
    { type: "write", index: 0, artist: "Toro y Moi", title: "Ordinary Pleasure", arrival: 20000 },
    { type: "write", index: 1, artist: "Earth, Wind & Fire", title: "September", arrival: 20600 },
    { type: "checking", rounds: 3, arrival: 25000 },
    { type: "check", index: 0, resolved: true, arrival: 25050 },
    { type: "check", index: 1, resolved: false, arrival: 25090 },
  ]);

const trace = (over: Partial<RunTrace> = {}): RunTrace => ({
  searches: [],
  searchCount: 3,
  rounds: 3,
  tracks: [
    { index: 0, source: "search", from: [1] },
    { index: 1, source: "search", from: [2, 3] },
  ],
  phases: [],
  totalMs: 25900, // the server's own end: never shown
  ...over,
});

// ── the clock ──

test("skew is the smallest arrival − at, and events without `at` land at arrival − skew", () => {
  const log = typical();
  assert.strictEqual(log.skew, LAG);
  assert.strictEqual(log.writes[0]!.at, 20000 - LAG);
  assert.strictEqual(log.marks.checkAt, 25000 - LAG);
  assert.strictEqual(log.checks[1]!.at, 25090 - LAG);
  // searches sit at the server's own times
  assert.strictEqual(log.searches[0]!.at, 800);
  assert.strictEqual(log.searches[0]!.doneAt, 1800);
});

test("the first `at` re-bases what was placed before it, so no mark is right of now", () => {
  const log = play(make(), [
    { type: "curating", arrival: 300 },
    { type: "search", id: 1, query: "x", at: 50, arrival: 400 },
  ]);
  assert.strictEqual(log.skew, 350);
  assert.strictEqual(log.marks.curateAt, 0); // 300 − 350, clamped
  assert.ok(liveNow(log, 400) >= lastMarkAt(log));
});

test("liveNow is clientElapsed − skew, never left of the last mark, and frozen at the end", () => {
  const log = typical();
  assert.strictEqual(liveNow(log, 30000), 30000 - LAG);
  assert.strictEqual(liveNow(log, 100), lastMarkAt(log));
  const done = runLogReducer(log, { type: "end", status: "done", trace: trace(), arrival: 25520 });
  assert.strictEqual(liveNow(done, 99999), done.totalMs);
});

test("the total is the clock's own reading at the end — not the server's totalMs", () => {
  const done = runLogReducer(typical(), { type: "end", status: "done", trace: trace(), arrival: 25520 });
  assert.strictEqual(done.totalMs, 25400);
  assert.strictEqual(done.marks.endAt, 25400);
  // the last second the clock showed is floor(total)
  assert.strictEqual(formatClock(liveNow(typical(), 25519)), "0:25");
  assert.strictEqual(formatSeconds(done.totalMs!), "25.4s");
});

test("an ended log takes no more events except the card's keys", () => {
  const done = runLogReducer(typical(), { type: "end", status: "stopped", arrival: 21000 });
  assert.strictEqual(runLogReducer(done, { type: "write", index: 5, artist: "a", title: "b", arrival: 22000 }), done);
  const keyed = runLogReducer(done, { type: "keys", keys: ["k0", "k1"] });
  assert.deepStrictEqual(keyed.trackKeys, ["k0", "k1"]);
});

// ── searches ──

test("repeats with ids are kept; searchCount is every search asked", () => {
  const log = typical();
  assert.deepStrictEqual(
    log.searches.map((s) => s.query),
    ["Toro y Moi", "Earth Wind Fire September", "Earth Wind Fire September"]
  );
  assert.strictEqual(log.searchCount, 3);
});

test("legacy id-less searches drop a repeat in a row and an empty query", () => {
  const log = play(make(), [
    { type: "search", query: "a", arrival: 1 },
    { type: "search", query: "a", arrival: 2 },
    { type: "search", query: "  ", arrival: 3 },
    { type: "search", query: "b", arrival: 4 },
  ]);
  assert.deepStrictEqual(
    log.searches.map((s) => [s.id, s.query]),
    [
      [1, "a"],
      [2, "b"],
    ]
  );
});

test("an answer for a search never asked creates it, asked at answer − ms", () => {
  const log = play(make(), [
    { type: "searched", id: 4, outcome: "results", cached: false, count: 3, ms: 700, at: 5000, arrival: 5100 },
  ]);
  assert.strictEqual(log.searches[0]!.at, 4300);
  assert.strictEqual(log.searches[0]!.doneAt, 5000);
  // and the ask that arrives late fills in the query, keeping the answer
  const later = runLogReducer(log, { type: "search", id: 4, query: "late", at: 4300, arrival: 5200 });
  assert.strictEqual(later.searches[0]!.query, "late");
  assert.strictEqual(later.searches[0]!.doneAt, 5000);
});

test("the trace fills in searches the stream never reported, and its count wins", () => {
  const log = play(make(), [{ type: "search", id: 1, query: "a", at: 100, arrival: 150 }]);
  const done = runLogReducer(log, {
    type: "end",
    status: "done",
    trace: trace({
      searchCount: 70,
      searches: [
        { id: 1, query: "a", at: 100 },
        { id: 2, query: "b", at: 200, outcome: "results", cached: false, count: 5, ms: 300 },
      ],
    }),
    arrival: 3000,
  });
  assert.deepStrictEqual(
    done.searches.map((s) => [s.id, s.doneAt]),
    [
      [1, null],
      [2, 500],
    ]
  );
  assert.strictEqual(done.searchCount, 70);
});

test("a write to the same row twice keeps the last; a refine records the rows it changed", () => {
  const r = play(newRunLog("refine", 2, "more instrumental"), [
    { type: "write", index: 3, artist: "a", title: "1", arrival: 100 },
    { type: "write", index: 1, artist: "b", title: "2", arrival: 200 },
    { type: "write", index: 3, artist: "c", title: "3", arrival: 300 },
  ]);
  assert.deepStrictEqual(r.writes.map((w) => [w.index, w.artist]), [
    [1, "b"],
    [3, "c"],
  ]);
  assert.deepStrictEqual(r.changed, [3, 1]);
  assert.deepStrictEqual(typical().changed, []);
});

// ── phases ──

test("phase tenths add up to the total exactly", () => {
  const done = runLogReducer(typical(), { type: "end", status: "done", trace: trace(), arrival: 25520 });
  const t = phaseTenths(done);
  assert.strictEqual(t.seed + t.searching + t.writing + t.checking, t.total);
  assert.strictEqual(t.total, 254);
  assert.strictEqual(t.searching, 199); // 0 → 19.88s, the first write
  assert.strictEqual(t.writing, 50); // → 24.88s, the checks begin
  assert.strictEqual(t.checking, 5); // → 25.4s, the end
  for (let arrival = 25000; arrival < 26000; arrival += 37) {
    const d = runLogReducer(typical(), { type: "end", status: "done", arrival });
    const p = phaseTenths(d);
    assert.strictEqual(p.seed + p.searching + p.writing + p.checking, p.total);
  }
});

test("a seed run counts its playlist reading as its own phase", () => {
  const log = play(make(), [
    { type: "seeding", arrival: 100 },
    { type: "curating", arrival: 2200 },
    { type: "write", index: 0, artist: "a", title: "b", arrival: 9000 },
    { type: "end", status: "done", arrival: 12000 },
  ]);
  const t = phaseTenths(log);
  assert.strictEqual(t.seed, 22);
  assert.match(defaultReadout(log)[0], /^Reading your playlist 2\.2s · searching 6\.8s · writing 3\.0s · checking 0s = 12\.0s$/);
});

test("formatSeconds and formatClock", () => {
  assert.strictEqual(formatSeconds(25400), "25.4s");
  assert.strictEqual(formatSeconds(40), "<0.1s");
  assert.strictEqual(formatSeconds(0), "0s");
  assert.strictEqual(formatSeconds(64200), "1:04.2");
  assert.strictEqual(formatClock(12999), "0:12");
  assert.strictEqual(formatClock(64000), "1:04");
});

// ── the trace's geometry ──

test("the live domain starts at 20s and steps up; a finished run fills the plot", () => {
  assert.strictEqual(domainFor(0, false), 20000);
  assert.strictEqual(domainFor(18000, false), 20000);
  assert.strictEqual(domainFor(18500, false), 30000);
  assert.strictEqual(domainFor(290000, false), 360000);
  assert.strictEqual(domainFor(25400, true), 25400);
});

test("ticks: the smallest step giving at most six", () => {
  assert.deepStrictEqual(ticksFor(20000, 348), [0, 5000, 10000, 15000, 20000]);
  assert.deepStrictEqual(ticksFor(25400, 348), [0, 5000, 10000, 15000, 20000, 25000]);
  // 15s steps would be seven ticks
  assert.deepStrictEqual(ticksFor(90000, 348), [0, 30000, 60000, 90000]);
});

test("search marks sit at answer time; the record's total label drops a crowding tick label", () => {
  const done = runLogReducer(typical(), { type: "end", status: "done", trace: trace(), arrival: 25520 });
  const L = layoutTrace(done, 0);
  assert.strictEqual(L.domain, 25400);
  assert.deepStrictEqual(
    L.searchMarks.map((m) => [m.id, m.style]),
    [
      [2, "filled"],
      [1, "outline"],
      [3, "dashed"],
    ]
  );
  assert.strictEqual(L.totalLabel?.text, "25.4s");
  const last = L.ticks.at(-1)!;
  assert.strictEqual(last.t, 25000);
  assert.strictEqual(last.label, null); // 6px from the total
  assert.strictEqual(L.nowX, null);
});

test("pending searches are counted, not drawn, and the label flips left near the edge", () => {
  const live = play(make(), [
    { type: "search", id: 1, query: "a", at: 100, arrival: 200 },
    { type: "search", id: 2, query: "b", at: 110, arrival: 210 },
  ]);
  const L = layoutTrace(live, 5000);
  assert.strictEqual(L.searchMarks.length, 0);
  assert.strictEqual(L.waiting?.count, 2);
  assert.strictEqual(L.waiting?.anchor, "start");
  const near = layoutTrace(live, 27000);
  assert.strictEqual(near.waiting?.anchor, "end");
});

test("a 0.1s check is one bundle labelled with the readout's own duration", () => {
  const done = runLogReducer(typical(), { type: "end", status: "done", trace: trace(), arrival: 25520 });
  const L = layoutTrace(done, 0);
  assert.strictEqual(L.checks?.mode, "bundle");
  if (L.checks?.mode !== "bundle") return;
  assert.strictEqual(L.checks.label, "2 checked in 0.5s · 1 unverified");
  assert.ok(L.checks.w >= 4);
  assert.match(defaultReadout(done)[0], /checking 0\.5s = 25\.4s$/);
});

test("checks spread wider than 4px each are drawn as ticks", () => {
  const log = play(make(), [
    { type: "checking", arrival: 1000 },
    { type: "check", index: 0, resolved: true, arrival: 3000 },
    { type: "check", index: 1, resolved: false, arrival: 6000 },
    { type: "end", status: "done", arrival: 7000 },
  ]);
  const L = layoutTrace(log, 0);
  assert.strictEqual(L.checks?.mode, "ticks");
});

test("a stop is marked at the end, and a refine with no searches says so", () => {
  const stopped = runLogReducer(typical(), { type: "end", status: "stopped", arrival: 25520 });
  const L = layoutTrace(stopped, 0);
  assert.strictEqual(L.end?.kind, "stopped");
  assert.strictEqual(L.end?.x, 64 + 348);
  assert.match(defaultReadout(stopped)[0], /^Stopped at 25\.4s — 2 of 8 written, 2 checked$/);
  // never left of a mark already drawn, even if the stop "arrives" early
  const early = runLogReducer(typical(), { type: "end", status: "stopped", arrival: 21520 });
  assert.strictEqual(early.totalMs, lastMarkAt(typical()));
  const r = play(newRunLog("refine", 2, "x"), [
    { type: "curating", arrival: 100 },
    { type: "write", index: 2, artist: "a", title: "b", arrival: 3000 },
    { type: "end", status: "done", arrival: 5000 },
  ]);
  assert.strictEqual(layoutTrace(r, 0).noSearches, true);
});

// ── keyboard order ──

test("eventOrder: drawn time, Search < Write < Check on ties; unanswered searches are not stops; checks are one stop", () => {
  const log = play(typical(), [{ type: "search", id: 4, query: "never answered", at: 2000, arrival: 2120 }]);
  assert.deepStrictEqual(eventOrder(log), [
    { lane: "search", id: 2 },
    { lane: "search", id: 1 },
    { lane: "search", id: 3 },
    { lane: "write", index: 0 },
    { lane: "write", index: 1 },
    { lane: "check" },
  ]);
  const tie = play(make(), [
    { type: "write", index: 0, artist: "a", title: "b", at: 1000, arrival: 1000 },
    { type: "searched", id: 1, outcome: "results", cached: false, at: 1000, arrival: 1000 },
  ]);
  assert.deepStrictEqual(eventOrder(tie), [
    { lane: "search", id: 1 },
    { lane: "write", index: 0 },
  ]);
});

// ── provenance ──

test("mentions: the artist's first real word, folded, as a whole word", () => {
  assert.ok(mentions("Earth, Wind & Fire", "Earth Wind Fire September"));
  assert.ok(mentions("D'Angelo", "d’angelo voodoo"));
  assert.ok(mentions("The Meters", "meters cissy strut"));
  assert.ok(mentions("Beyoncé", "beyonce halo"));
  assert.ok(!mentions("Toro y Moi", "chillwave 2010s"));
  assert.ok(!mentions("Jamiroquai", "jam session"));
});

const withSources = (tracks: RunTrace["tracks"]) => {
  const log = play(typical(), [
    { type: "write", index: 2, artist: "Grant Green", title: "Idle Moments", arrival: 21000 },
    { type: "write", index: 3, artist: "Chromeo", title: "Fancy Footwork", arrival: 21500 },
    { type: "check", index: 2, resolved: true, arrival: 25100 },
    { type: "check", index: 3, resolved: false, arrival: 25110 },
    { type: "end", status: "done", trace: trace({ tracks }), arrival: 25520 },
  ]);
  return runLogReducer(log, { type: "keys", keys: ["k0", "k1", "k2", "k3"] });
};

test("provenance wording follows the table", () => {
  const log = withSources([
    { index: 0, source: "search", from: [1] },
    { index: 1, source: "search", from: [3, 2] },
    { index: 2, source: "no-ref", from: [] },
    { index: 3, source: "unmatched", from: [] },
  ]);
  const p0 = provenanceOf([log], "k0", "Toro y Moi")!;
  assert.strictEqual(p0.line, "searched by name: “Toro y Moi”");
  assert.deepStrictEqual(p0.searchIds, [1]);
  const p1 = provenanceOf([log], "k1", "")!;
  assert.strictEqual(p1.line, "searched by name: “Earth Wind Fire September” (and 1 more search)");
  assert.deepStrictEqual(p1.searchIds, [2, 3]);
  assert.strictEqual(provenanceOf([log], "k2", "")!.line, "not from a search — the curator named it from memory");
  assert.strictEqual(
    provenanceOf([log], "k3", "")!.line,
    "the search result it quoted didn't match, and Spotify couldn't confirm the song"
  );
  assert.strictEqual(provenanceOf([log], "nope", ""), null);
});

test("a song that came up in another search's results is said so", () => {
  const log = withSources([{ index: 1, source: "search", from: [1] }]);
  assert.strictEqual(
    provenanceOf([log], "k1", "")!.line,
    "not searched by name — it came up in the results for “Toro y Moi”"
  );
  assert.deepStrictEqual(yieldsOf(log, 1), [1]);
  assert.deepStrictEqual(yieldsOf(log, 2), []);
});

test("no trace sent: nothing is claimed", () => {
  const log = runLogReducer(runLogReducer(typical(), { type: "end", status: "done", arrival: 25520 }), {
    type: "keys",
    keys: ["k0", "k1"],
  });
  assert.strictEqual(provenanceOf([log], "k0", ""), null);
});

test("a refine's unchanged rows fall through to the take that wrote them; earlier is worded per kind", () => {
  const take1 = withSources([{ index: 0, source: "search", from: [1] }, { index: 1, source: "earlier", from: [] }]);
  const take2 = runLogReducer(
    play(newRunLog("refine", 2, "more instrumental"), [
      { type: "write", index: 1, artist: "The Meters", title: "Cissy Strut", arrival: 3000 },
      { type: "end", status: "done", trace: trace({ tracks: [{ index: 1, source: "earlier", from: [] }] }), arrival: 6000 },
    ]),
    { type: "keys", keys: ["k0", "m1", "k2", "k3"] }
  );
  const logs = [take1, take2];
  assert.strictEqual(provenanceOf(logs, "k0", "")!.take, 1);
  const m1 = provenanceOf(logs, "m1", "")!;
  assert.strictEqual(m1.take, 2);
  assert.strictEqual(m1.line, "from search results the curator saw in an earlier take");
  assert.strictEqual(provenanceOf([take1], "k1", "")!.line, "from search results the curator had already seen");
});

test("the record's default readout: phases that sum, then searches and rounds", () => {
  const done = runLogReducer(typical(), { type: "end", status: "done", trace: trace(), arrival: 25520 });
  assert.deepStrictEqual(defaultReadout(done), [
    "Searching 19.9s · writing 5.0s · checking 0.5s = 25.4s",
    "3 searches in 3 model rounds",
  ]);
  assert.deepStrictEqual(defaultReadout(done, { finishing: true }), [
    "Spotify answered all 2 in 0.5s.",
    "The card shows the results one at a time.",
  ]);
  assert.deepStrictEqual(defaultReadout(make()), ["Waiting for the curator's first search…", ""]);
});
