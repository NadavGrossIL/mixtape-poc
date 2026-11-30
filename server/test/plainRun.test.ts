// Level 1 of the run panel (client/src/plainRun.ts, 2026-11-29): the words a
// listener reads by default — the wait's live line and "Looked up so far",
// the card's summary line, a hovered song's origin. Each is built only from
// real events, never repeats the headline above it, and no hostile input
// prints NaN, undefined, null or Infinity.

import test from "node:test";
import assert from "node:assert";
import { type RunLog, type RunLogEvent, newRunLog, runLogReducer } from "../../client/src/runLog.ts";
import { liveLine, lookedUp, madeLine, ordinal, plainDuration, songOrigin, takeSummary } from "../../client/src/plainRun.ts";
import { waitHeadline } from "../../client/src/generationRun.ts";

const A = (at: number) => ({ at, arrival: at + 100 });
const live = (events: RunLogEvent[], kind: RunLog["kind"] = "make", take = 1) =>
  events.reduce(runLogReducer, newRunLog(kind, take, "rain"));
const BAD = /NaN|undefined|null|Infinity/;
const song = (resolved?: boolean) => ({ artist: "Nick Drake", title: "Pink Moon", ...(resolved === undefined ? {} : { resolved }) });

test("the live line names what is happening now, and never says the headline again", () => {
  const start = { stage: null, logTracks: [], submitted: { prompt: "rain", seed: null } };
  assert.strictEqual(liveLine(start), "Sending your prompt");
  assert.strictEqual(liveLine({ ...start, submitted: { prompt: "", seed: "Sunday Slow" } }), "Sending your playlist");

  const seeding = { stage: "seeding" as const, logTracks: [], submitted: { prompt: "", seed: "Sunday Slow" } };
  assert.strictEqual(liveLine(seeding), "Going through the songs in “Sunday Slow”");

  const thinking = live([{ type: "curating", ...A(50) }, { type: "round", n: 1, ...A(60) }]);
  const p = { stage: "curating" as const, logTracks: [], run: thinking, submitted: { prompt: "rain", seed: null } };
  assert.strictEqual(liveLine(p), "Thinking about your prompt");

  const searching = live([
    { type: "round", n: 1, ...A(60) },
    { type: "rounded", n: 1, ms: 4000, searches: 2, ...A(4060) },
    { type: "search", id: 1, query: "Nick Drake Northern Sky", ...A(4070) },
    { type: "search", id: 2, query: "pink moon era folk", ...A(4071) },
  ]);
  assert.strictEqual(liveLine({ ...p, run: searching }), "Looking up “pink moon era folk” and 1 more");
  const one = runLogReducer(searching, { type: "searched", id: 2, outcome: "results", cached: false, count: 10, ...A(4400) });
  assert.strictEqual(liveLine({ ...p, run: one }), "Looking up “Nick Drake Northern Sky”");
  const both = runLogReducer(one, { type: "searched", id: 1, outcome: "results", cached: false, count: 10, ...A(4500) });
  assert.strictEqual(liveLine({ ...p, run: both }), "Going through what Spotify sent back");
  const next = runLogReducer(both, { type: "round", n: 2, ...A(4510) });
  assert.strictEqual(liveLine({ ...p, run: next }), "Going through what Spotify sent back");

  // writing: song N of 8, capped — never "song 9 of 8"
  const four = [song(), song(), song(), song()];
  assert.strictEqual(liveLine({ ...p, run: next, logTracks: four }), "Writing song 5 of 8");
  const eight = Array.from({ length: 8 }, () => song());
  assert.strictEqual(liveLine({ ...p, run: next, logTracks: eight }), "All 8 songs written");

  // checking: counted as the sleeve shows its marks
  const checking = [song(true), song(false), song(), song(), song(), song(), song(), song()];
  const c = { ...p, stage: "resolving" as const, run: next, logTracks: checking };
  // found among the marks shown: one found, one not, six not shown yet
  assert.strictEqual(liveLine(c), "1 of 8 found on Spotify");
  // no mark down yet: never "0 of 8 found"
  assert.strictEqual(liveLine({ ...c, logTracks: eight }), "Checking the songs on Spotify");
  // the first mark a miss: still never "0 of 8 found"
  assert.strictEqual(liveLine({ ...c, logTracks: [song(false), ...eight.slice(1)] }), "Checking the songs on Spotify");
  assert.notStrictEqual(liveLine(c), waitHeadline(c));
  const all = Array.from({ length: 8 }, (_, i) => song(i !== 3));
  assert.strictEqual(liveLine({ ...c, logTracks: all }), "7 of 8 found on Spotify");
  assert.strictEqual(liveLine({ ...c, logTracks: eight.map(() => song(true)) }), "All 8 found on Spotify");

  // the headline and the line are a pair at every phase: never the same words
  for (const q of [start, seeding, p, { ...p, run: searching }, { ...p, run: both }, { ...p, logTracks: four }, c]) {
    assert.notStrictEqual(liveLine(q).toLowerCase(), waitHeadline(q).toLowerCase());
    assert.doesNotMatch(liveLine(q), /model|call \d|ms\b/);
  }
});

test("Looked up so far: the queries only, each once, oldest first; refused and empty ones left out", () => {
  const run = live([
    { type: "search", id: 1, query: "  Nick Drake   Northern Sky ", ...A(10) },
    { type: "search", id: 2, query: "", ...A(20) },
    { type: "search", id: 3, query: "nick drake northern sky", ...A(30) },
    { type: "search", id: 4, query: "pink moon era folk", ...A(40) },
    { type: "search", id: 5, query: "one too many", ...A(50) },
    { type: "searched", id: 5, outcome: "budget", cached: false, ...A(60) },
  ]);
  assert.deepStrictEqual(lookedUp(run), ["Nick Drake Northern Sky", "pink moon era folk"]);
  assert.deepStrictEqual(lookedUp(null), []);
  assert.deepStrictEqual(lookedUp({ searches: "nope" } as unknown as RunLog), []);
});

test("the summary line: how long and how many Spotify searches, never the found count", () => {
  const done = live([
    { type: "search", id: 1, query: "a", ...A(10) },
    { type: "search", id: 2, query: "b", ...A(20) },
    { type: "search", id: 3, query: "c", ...A(30) },
    { type: "searched", id: 3, outcome: "repeat-cap", cached: false, ...A(40) },
    { type: "end", status: "done", arrival: 23_400 + 100 },
  ]);
  assert.strictEqual(madeLine(done, { numbered: false }), "Made in 23s from 2 Spotify searches.");
  const take2 = { ...done, take: 2 };
  assert.strictEqual(madeLine(take2, { numbered: true }), "Take 2 made in 23s from 2 Spotify searches.");
  const none = live([{ type: "end", status: "done", arrival: 800 }], "refine", 3);
  assert.strictEqual(madeLine(none, { numbered: true }), "Take 3 made in under a second with no Spotify searches.");
  const oneSearch = { ...done, searches: done.searches.slice(0, 1), searchCount: 1 };
  assert.match(madeLine(oneSearch, { numbered: false })!, /from 1 Spotify search\.$/);
  // running, stopped: no line
  assert.strictEqual(madeLine(live([]), { numbered: false }), null);
  assert.strictEqual(madeLine({ ...done, status: "stopped" }, { numbered: false }), null);
  assert.strictEqual(madeLine(null, { numbered: false }), null);
  assert.doesNotMatch(madeLine(done, { numbered: false })!, /found/);
  assert.strictEqual(plainDuration(64_000), "1m 4s");
  assert.strictEqual(plainDuration(120_000), "2m");
});

test("the summary line survives hostile logs", () => {
  const hostile = [
    { ...newRunLog("make", 1, ""), status: "done", totalMs: NaN, searchCount: Infinity },
    { ...newRunLog("make", NaN, ""), status: "done", totalMs: -5, searchCount: NaN, searches: [] },
    { ...newRunLog("refine", undefined as unknown as number, ""), status: "done", totalMs: null, searchCount: undefined },
    { ...newRunLog("make", 2, ""), status: "done", totalMs: "12" as unknown as number, searchCount: null },
  ] as unknown as RunLog[];
  for (const h of hostile) {
    const line = madeLine(h, { numbered: true });
    assert.ok(line, "a line");
    assert.doesNotMatch(line!, BAD);
  }
});

const madeWith = (sources: unknown, checks: RunLogEvent[] = []) => {
  const run = live([
    { type: "search", id: 1, query: "pink moon era folk", ...A(10) },
    { type: "searched", id: 1, outcome: "results", cached: false, count: 10, ...A(400) },
    { type: "write", index: 0, artist: "Nick Drake", title: "Pink Moon", ...A(900) },
    { type: "write", index: 1, artist: "Vashti Bunyan", title: "Diamond Day", ...A(950) },
    ...checks,
    { type: "end", status: "done", trace: { tracks: sources } as never, arrival: 2000 },
  ]);
  return runLogReducer(run, { type: "keys", keys: ["k0", "k1"] });
};

test("an open card row says where its song came from in one short line", () => {
  const run = madeWith([
    { index: 0, source: "search", from: [1], hits: [{ id: 1, rank: 6, of: 10 }] },
    { index: 1, source: "no-ref", from: [] },
  ]);
  assert.strictEqual(songOrigin([run], "k0", { resolved: true }), "From “pink moon era folk” · Spotify's 6th result");
  assert.strictEqual(songOrigin([run], "k1", { resolved: true }), "Picked without a search");
  // an unverified song is "picked", never "found", and has no rank; the
  // row's own "not on Spotify" tag says the rest, so the line doesn't
  assert.strictEqual(songOrigin([run], "k0", { resolved: false }), "Picked after searching “pink moon era folk”");
  // no record at all: nothing to add to the row
  assert.strictEqual(songOrigin([], "k0", { resolved: false }), null);
  // the result it cited didn't match: said plainly, with or without Spotify's own find
  const odd = madeWith([{ index: 0, source: "unmatched", from: [1] }, { index: 1, source: "earlier", from: [] }]);
  assert.strictEqual(songOrigin([odd], "k0", { resolved: true }), "Spotify found it; the search result it cited didn't match");
  assert.strictEqual(songOrigin([odd], "k0", { resolved: false }), "The search result it cited didn't match");
  assert.strictEqual(songOrigin([odd], "k1", { resolved: true }), "From results it had already looked up");
  assert.strictEqual(songOrigin([odd], "k1", { resolved: false }), "Picked from results it had already looked up");
  assert.strictEqual(songOrigin([], "k0", { resolved: true }), null);
  // an older take's song keeps its credit, with no "Kept from take 1": the
  // NEW tags and the take's change line say which songs are not kept
  assert.strictEqual(
    songOrigin([run], "k0", { resolved: true }, { numbered: true, currentTake: 2 }),
    "From “pink moon era folk” · Spotify's 6th result"
  );
  // a take newer than the card's (after an undo) still says which
  assert.strictEqual(
    songOrigin([{ ...run, take: 3 }], "k0", { resolved: true }, { numbered: true, currentTake: 2 }),
    "Take 3 · From “pink moon era folk” · Spotify's 6th result"
  );
});

test("a row's source line survives hostile sources and logs", () => {
  const bad = [
    madeWith([{ index: 0, source: "search", from: [1], hits: [{ id: 1, rank: NaN, of: 10 }] }]),
    madeWith([{ index: 0, source: "search", from: "1" }]),
    madeWith([{ index: 0, source: "weird", from: [] }]),
    { ...madeWith([]), sources: "nope", trackKeys: ["k0"] },
    { ...madeWith([]), trackKeys: null },
    { ...madeWith([{ index: 0, source: "search", from: [1] }]), searches: [{ id: 1, query: undefined }] },
  ] as unknown as RunLog[];
  for (const log of bad) {
    for (const resolved of [true, false, undefined]) {
      const line = songOrigin([log], "k0", { resolved });
      if (line !== null) assert.doesNotMatch(line, BAD);
    }
  }
  assert.strictEqual(songOrigin(null, "k0", { resolved: true }), null);
  assert.strictEqual(songOrigin([madeWith([])], "k0", null), null);
});

test("a result's place in words: top, then 2nd, 3rd, 4th, and the teens", () => {
  const cases: [number, string][] = [[1, "top"], [2, "2nd"], [3, "3rd"], [4, "4th"], [11, "11th"], [12, "12th"], [13, "13th"], [21, "21st"], [22, "22nd"], [23, "23rd"], [111, "111th"]];
  for (const [n, w] of cases) assert.strictEqual(ordinal(n), w);
  const run = madeWith([{ index: 0, source: "search", from: [1], hits: [{ id: 1, rank: 1, of: 10 }] }, { index: 1, source: "no-ref", from: [] }]);
  assert.strictEqual(songOrigin([run], "k0", { resolved: true }), "From “pink moon era folk” · Spotify's top result");
  // an unverified song from that result is "picked", never "found" or a bare claim
  assert.strictEqual(songOrigin([run], "k0", { resolved: false }), "Picked after searching “pink moon era folk”");
});

test("the sheet's summary for a take says what that take did", () => {
  const ended = (kind: RunLog["kind"], ask: string, changed: number[], ms = 12_000) =>
    ({ ...newRunLog(kind, 2, ask), status: "done", totalMs: ms, changed, searchCount: 3 }) as RunLog;
  assert.strictEqual(takeSummary(ended("refine", "more instrumental", [1, 3, 5])), "Swapped 3 songs for “more instrumental” in 12s.");
  assert.strictEqual(takeSummary(ended("refine", "more instrumental", [])), "Rewrote the notes for “more instrumental” in 12s.");
  assert.strictEqual(takeSummary(ended("replace", "", [3], 9000)), "Replaced song 04 in 9s.");
  assert.strictEqual(takeSummary(ended("make", "rain", [], 22_000)), "Made in 22s from 3 Spotify searches.");
  assert.strictEqual(takeSummary(ended("refine", "x", [0]), { undone: true }), "Swapped 1 song for “x” in 12s. Undone.");
  assert.strictEqual(takeSummary({ ...ended("make", "rain", []), status: "running" } as RunLog), null);
  assert.strictEqual(takeSummary(null), null);
});

test("a refine accounts for every song: kept ones keep their credit, new unsearched ones say so", () => {
  const make = { ...newRunLog("make", 1, "rain"), status: "done" as const, searches: [{ id: 1, query: "Nick Drake", at: 0, doneAt: 5 }] as RunLog["searches"],
    writes: [{ index: 0, artist: "Nick Drake", title: "Pink Moon", at: 10 }, { index: 1, artist: "Low", title: "Words", at: 11 }],
    trackKeys: ["a", "b"], sources: [{ index: 0, source: "search" as const, from: [1], hits: [{ id: 1, rank: 2, of: 10 }] }, { index: 1, source: "search" as const, from: [1] }] };
  const refine = { ...newRunLog("refine", 2, "slower"), status: "done" as const, changed: [1],
    writes: [{ index: 1, artist: "Grouper", title: "Heavy Water", at: 10 }], trackKeys: ["a", "c"], sources: [{ index: 1, source: "earlier" as const, from: [] }] };
  assert.strictEqual(songOrigin([make, refine], "a", { resolved: true }, { numbered: true, currentTake: 2 }), "From “Nick Drake” · Spotify's 2nd result");
  assert.strictEqual(songOrigin([make, refine], "c", { resolved: true }, { numbered: true, currentTake: 2 }), "Picked without a new search");
  // the take on the card itself names no take
  assert.strictEqual(songOrigin([make], "a", { resolved: true }, { numbered: true, currentTake: 1 }), "From “Nick Drake” · Spotify's 2nd result");
});
