// The run log (client/src/runLog.ts, 2026-11-29): one run on one clock.
// Server `at` places an event; skew = min(arrival − at) places the rest; the
// live "now" is never left of a mark; the total is that "now" at the end, so
// the frozen clock and the total cannot disagree (the "0:26 vs 25s" bug).
// Repeats are kept; the trace's scale and ticks follow the design spec's
// rules; the keyboard steps through events in drawn order; and each song's
// source is worded as the spec's table says, claiming nothing the server did
// not send. Second pass (2026-11-29): the model's calls and Spotify's calls
// are drawn where they ran, each figure in the summary is labelled and never
// summed, and no hostile input prints NaN, undefined, null or Infinity.

import test from "node:test";
import assert from "node:assert";
import {
  type RunLog,
  type RunLogEvent,
  callsOf,
  domainFor,
  formatAt,
  formatClock,
  formatSeconds,
  lastMarkAt,
  liveNow,
  mentions,
  modelMs,
  newRunLog,
  provenanceOf,
  runLogReducer,
  songNumber,
  sourceLine,
  streamLogEvent,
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

// ── the words and figures ──

test("T4: durations under a second in milliseconds, then tenths; moments always in tenths", () => {
  const table: [number, string][] = [
    [0, "0 ms"],
    [49, "49 ms"],
    [50, "50 ms"],
    [99, "99 ms"],
    [100, "100 ms"],
    [999.4, "999 ms"],
    [999.6, "1.0s"],
    [1040, "1.0s"],
    [25400, "25.4s"],
    [59940, "59.9s"],
    [59960, "1:00.0"],
    [60000, "1:00.0"],
    [64200, "1:04.2"],
  ];
  for (const [ms, want] of table) assert.strictEqual(formatSeconds(ms), want, `formatSeconds(${ms})`);
  assert.strictEqual(formatAt(0), "0.0s");
  assert.strictEqual(formatAt(4930), "4.9s");
  assert.strictEqual(formatAt(64200), "1:04.2");
  assert.strictEqual(formatClock(12999), "0:12");
  assert.strictEqual(formatClock(64000), "1:04");
});

test("the live domain starts at 20s and steps up; a finished run fills the plot", () => {
  assert.strictEqual(domainFor(0, false), 20000);
  assert.strictEqual(domainFor(18000, false), 20000);
  assert.strictEqual(domainFor(18500, false), 30000);
  assert.strictEqual(domainFor(290000, false), 360000);
  assert.strictEqual(domainFor(25400, true), 25400);
});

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
  // the typical run's song 02 failed its check: the line says so (2026-11-29)
  // one search per song (2026-11-30): never "(and 1 more search)"
  assert.strictEqual(p1.line, "searched by name: “Earth Wind Fire September” · not on Spotify: it couldn't confirm this song");
  assert.deepStrictEqual(p1.searchIds, [2]); // the one credit: the earliest, no ranks sent
  assert.strictEqual(provenanceOf([log], "k2", "")!.line, "picked without a search");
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
    "not searched by name — it came up in the results for “Toro y Moi” · not on Spotify: it couldn't confirm this song"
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
  assert.strictEqual(m1.line, "from search results it saw in an earlier take");
  assert.strictEqual(provenanceOf([take1], "k1", "")!.line, "from search results it had already looked up · not on Spotify: it couldn't confirm this song");
});

// ── the second pass (2026-11-29): model calls, Spotify's calls, truth ──

// A run on the new contract: the model's two calls timed, searches with
// their wait and call, songs written inside the second call, then checks.
// Every server event arrives 100ms after its `at`.
const modern = (): RunLog =>
  play(make(), [
    { type: "curating", at: 50, arrival: 150 },
    { type: "round", n: 1, at: 100, arrival: 200 },
    { type: "rounded", n: 1, at: 4300, ms: 4200, searches: 3, arrival: 4400 },
    { type: "search", id: 1, query: "Nick Drake", at: 4310, arrival: 4410 },
    { type: "search", id: 2, query: "Bon Iver", at: 4311, arrival: 4411 },
    { type: "search", id: 3, query: "Nick Drake", at: 4312, arrival: 4412 },
    { type: "searched", id: 2, outcome: "results", cached: false, count: 10, ms: 389, waitMs: 0, callMs: 389, at: 4700, arrival: 4800 },
    { type: "searched", id: 1, outcome: "results", cached: false, count: 10, ms: 410, waitMs: 0, callMs: 410, at: 4720, arrival: 4820 },
    { type: "searched", id: 3, outcome: "results", cached: true, count: 10, ms: 409, waitMs: 409, callMs: 0, at: 4721, arrival: 4821 },
    { type: "round", n: 2, at: 4800, arrival: 4900 },
    { type: "write", index: 0, artist: "Nick Drake", title: "Pink Moon", arrival: 8100 },
    { type: "write", index: 1, artist: "Bon Iver", title: "Holocene", arrival: 8700 },
    { type: "rounded", n: 2, at: 12000, ms: 7200, committed: true, arrival: 12100 },
    { type: "checking", rounds: 2, arrival: 12200 },
    { type: "check", index: 0, resolved: true, arrival: 12250 },
    { type: "check", index: 1, resolved: true, arrival: 12290 },
  ]);
const modernTrace = (over: Partial<RunTrace> = {}): RunTrace =>
  trace({
    searchCount: 3,
    rounds: 2,
    tracks: [
      { index: 0, source: "search", from: [1, 3], hits: [{ id: 1, rank: 1, of: 10 }, { id: 3, rank: 1, of: 10 }] },
      { index: 1, source: "search", from: [1], hits: [{ id: 1, rank: 6, of: 10 }] },
    ],
    ...over,
  });
const modernDone = (over: Partial<RunTrace> = {}) =>
  runLogReducer(modern(), { type: "end", status: "done", trace: modernTrace(over), arrival: 12500 });

test("model calls are kept with their start, answer and what they asked", () => {
  const done = modernDone();
  assert.deepStrictEqual(
    callsOf(done).map((c) => [c.n, c.at, c.doneAt, c.searches ?? null, c.committed ?? false]),
    [
      [1, 100, 4300, 3, false],
      [2, 4800, 12000, null, true],
    ]
  );
  assert.strictEqual(done.totalMs, 12400);
  assert.strictEqual(modelMs(done), 11400);
});

test("the trace fills what the stream never sent: calls, wait and call times, the server's sum", () => {
  const done = runLogReducer(typical(), {
    type: "end",
    status: "done",
    arrival: 25520,
    trace: trace({
      calls: [
        { n: 1, at: 100, ms: 600, searches: 3 },
        { n: 2, at: 2000, ms: 30000, committed: true }, // past the client's end: clamped
        { n: Number.NaN, at: 5 } as never,
      ],
      searches: [{ id: 2, query: "Earth Wind Fire September", at: 810, outcome: "results", cached: false, count: 10, ms: 900, waitMs: 500, callMs: 400 }],
      searchLiveCallMs: 640,
    }),
  });
  assert.deepStrictEqual(callsOf(done).map((c) => [c.n, c.doneAt]), [
    [1, 700],
    [2, 25400],
  ]);
  const s2 = done.searches.find((s) => s.id === 2)!;
  assert.strictEqual(s2.callMs, 400);
  assert.strictEqual(s2.waitMs, 500);
  assert.strictEqual(done.spotify?.searchLiveCallMs, 640);
});

test("T12: a song's place in a search's results is a fact about the results, never that it was searched for", () => {
  const done = runLogReducer(modernDone(), { type: "keys", keys: ["k0", "k1"] });
  assert.strictEqual(provenanceOf([done], "k0", "")!.line, "searched by name: result 1 of 10 for “Nick Drake”"); // one credit per song
  assert.strictEqual(provenanceOf([done], "k1", "")!.line, "result 6 of 10 for “Nick Drake” — not searched by name");
});

test("streamLogEvent maps the shared events and drops what it can't place", () => {
  assert.deepStrictEqual(streamLogEvent("round", { n: 2, at: 4800 }, 4900), { type: "round", n: 2, at: 4800, arrival: 4900 });
  assert.deepStrictEqual(streamLogEvent("rounded", { n: 2, at: 12000, ms: 7200, committed: true }, 12100), {
    type: "rounded",
    n: 2,
    at: 12000,
    ms: 7200,
    committed: true,
    arrival: 12100,
  });
  assert.strictEqual(streamLogEvent("round", { n: "2" }, 1), null);
  assert.strictEqual(streamLogEvent("searched", { id: 1 }, 1), null);
  assert.strictEqual(streamLogEvent("track", { index: 0 }, 1), null);
  const e = streamLogEvent("searched", { id: 1, outcome: "results", cached: false, at: 10, waitMs: 3, callMs: 7, count: 10 }, 20);
  assert.deepStrictEqual(e, { type: "searched", id: 1, outcome: "results", cached: false, count: 10, waitMs: 3, callMs: 7, at: 10, arrival: 20 });
});

// ── T5: nothing hostile reaches the screen ──

const BAD = /NaN|undefined|null|Infinity/;
const hostileValues: unknown[] = [undefined, null, Number.NaN, Infinity, -Infinity, -5, "7", {}, []];

test("T5: the formatters never print NaN, undefined, null or Infinity", () => {
  for (const v of hostileValues) {
    for (const f of [formatSeconds, formatAt, formatClock, songNumber]) {
      const out = (f as (x: unknown) => string)(v);
      assert.ok(!BAD.test(out), `${f.name}(${String(v)}) = ${out}`);
    }
  }
  assert.strictEqual(songNumber(undefined), "—");
  assert.strictEqual(songNumber(2.5), "—");
  assert.strictEqual(formatSeconds(Number.NaN), "—");
});

test("T5: a hostile stream and trace (the replace whose sources had no index) prints nothing broken", () => {
  const h = play(newRunLog("replace", 2, ""), [
    { type: "curating", arrival: Number.NaN },
    { type: "round", n: Number.NaN, at: 5, arrival: 10 },
    { type: "round", n: 1, at: Number.POSITIVE_INFINITY, arrival: 10 },
    { type: "rounded", n: 1, at: 900, ms: Number.NaN, arrival: 1000 },
    { type: "search", id: 1, query: "Bon Iver", at: Number.NaN, arrival: 1100 },
    { type: "search", query: "", arrival: 1200 },
    { type: "searched", id: 1, outcome: "results", cached: false, count: Number.NaN, ms: Infinity, waitMs: -3, callMs: Number.NaN, at: 1500, arrival: 1600 },
    { type: "searched", id: 2, outcome: "results", cached: false, at: 1700, arrival: 1800 },
    { type: "write", index: 4, artist: "Bon Iver", title: "Holocene", arrival: 2000 },
    { type: "write", index: undefined as never, artist: undefined as never, title: undefined as never, arrival: 2100 },
    { type: "check", index: -1, resolved: true, arrival: 2200 },
    { type: "check", index: 4, resolved: true, arrival: 2300 },
  ]);
  const ended = runLogReducer(h, {
    type: "end",
    status: "done",
    arrival: 2500,
    trace: {
      searches: [{ id: 2, query: undefined as never, at: Number.NaN }, null as never],
      searchCount: Number.NaN,
      rounds: Infinity,
      tracks: [
        { index: 4, source: "search", from: [1] },
        { source: "search", from: [2] } as never, // the r3 fixture's rows[1], undefined
        { index: Number.NaN, source: "search", from: [2] },
        { index: 1.5, source: "earlier", from: [] },
        { index: 5, source: "search", from: [Number.NaN, 2], hits: [{ id: 2, rank: Number.NaN, of: 10 }, null as never] },
      ],
      phases: [],
      totalMs: Number.NaN,
      calls: [{ n: 1, at: Number.NaN }, null as never],
      searchLiveCallMs: Number.NaN,
    } as RunTrace,
  });
  assert.deepStrictEqual(ended.sources?.map((x) => x.index), [4, 5]);
  assert.deepStrictEqual(yieldsOf(ended, 2), []); // 5 was never written by this take
  const logs = [h, ended, runLogReducer(h, { type: "end", status: "failed", cause: "deadline", arrival: Number.NaN }), make()];
  for (const log of logs) {
    // the step list and the card's lines read these; runSteps.test.ts and
    // plainRun.test.ts check their words
    const strings = [...[0, 1, 4, 5, -1].map((i) => sourceLine(log, i)?.line ?? ""), formatAt(log.totalMs)];
    for (const s of strings) assert.ok(!BAD.test(s), `printed: ${s}`);
    assert.ok(Number.isFinite(lastMarkAt(log)));
  }
});
