// A generate run's state moves the way App's setters used to move it: a
// start clears the last run's stage, log, seed and error; songs land by
// index in any order and holes stay holes until they arrive; a resolve
// only ticks a song that landed; every failure bumps the tick; the run's
// end leaves the error up. A start remembers what it sent, and the seed's
// name is the server's once it names it. The waiting headline says only the
// phase the events have reached, and counts a song Spotify couldn't find
// as checked.

import test from "node:test";
import assert from "node:assert";
import {
  generationIdle,
  generationRun,
  waitHeadline,
  waitPhase,
  type GenerationState,
} from "../../client/src/generationRun.ts";

const loading = (over: Partial<GenerationState> = {}): GenerationState => ({
  ...generationIdle,
  loading: true,
  ...over,
});

// ── the reducer ──

test("started resets the stage, log and error, keeps the tick, and remembers what was sent", () => {
  const before: GenerationState = {
    loading: false,
    stage: "resolving",
    logTracks: [{ artist: "a", title: "t", resolved: true }],
    searches: ["bon iver"],
    submitted: { prompt: "last time", seed: "Old Crate" },
    error: { message: "x", detail: "d", booked: true },
    errorTick: 4,
  };
  assert.deepStrictEqual(
    generationRun(before, { type: "started", prompt: " rain on the window ", seed: null }),
    {
      ...generationIdle,
      loading: true,
      submitted: { prompt: "rain on the window", seed: null },
      errorTick: 4,
    }
  );
});

test("what was sent stays put through the run and after it", () => {
  let s = generationRun(generationIdle, { type: "started", prompt: "slow coffee", seed: "Sunday" });
  s = generationRun(s, { type: "stage", stage: "curating" });
  s = generationRun(s, { type: "search", query: "nils frahm" });
  s = generationRun(s, { type: "finished" });
  assert.deepStrictEqual(s.submitted, { prompt: "slow coffee", seed: "Sunday" });
});

test("a seed-only start sends no prompt; the seeding event's name replaces the picker's", () => {
  // a pasted link knows only its id until the server names it
  let s = generationRun(generationIdle, { type: "started", prompt: "", seed: "" });
  assert.deepStrictEqual(s.submitted, { prompt: "", seed: null });
  s = generationRun(s, { type: "seeding", name: "Late Night Drive" });
  assert.deepStrictEqual(s.submitted, { prompt: "", seed: "Late Night Drive" });
  // no name in the event: the picker's name stands
  let t = generationRun(generationIdle, { type: "started", prompt: "x", seed: "Mine" });
  t = generationRun(t, { type: "seeding" });
  assert.deepStrictEqual(t.submitted, { prompt: "x", seed: "Mine" });
});

test("search appends what the curator looked up, in order", () => {
  let s = generationRun(loading(), { type: "search", query: "bon iver flume" });
  s = generationRun(s, { type: "search", query: " nils frahm says " });
  assert.deepStrictEqual(s.searches, ["bon iver flume", "nils frahm says"]);
});

test("an empty search, or the same one twice in a row, is the same state", () => {
  const s = generationRun(loading(), { type: "search", query: "bon iver" });
  assert.strictEqual(generationRun(s, { type: "search", query: "bon iver" }), s);
  assert.strictEqual(generationRun(s, { type: "search", query: "   " }), s);
  // asked again later, after something else, it is a new line
  const later = generationRun(generationRun(s, { type: "search", query: "x" }), { type: "search", query: "bon iver" });
  assert.deepStrictEqual(later.searches, ["bon iver", "x", "bon iver"]);
});

test("seeding sets the stage", () => {
  const s = generationRun(loading(), { type: "seeding" });
  assert.strictEqual(s.stage, "seeding");
});

test("stage sets the stage, and the same stage twice is the same state", () => {
  const s = generationRun(loading(), { type: "stage", stage: "curating" });
  assert.strictEqual(s.stage, "curating");
  assert.strictEqual(generationRun(s, { type: "stage", stage: "curating" }), s);
});

test("track writes by index out of order and keeps the holes", () => {
  let s = generationRun(loading(), { type: "track", index: 3, artist: "d", title: "4" });
  s = generationRun(s, { type: "track", index: 1, artist: "b", title: "2" });
  assert.strictEqual(s.logTracks.length, 4);
  assert.strictEqual(s.logTracks[0], undefined);
  assert.strictEqual(s.logTracks[2], undefined);
  assert.deepStrictEqual(s.logTracks[1], { artist: "b", title: "2" });
  assert.deepStrictEqual(s.logTracks[3], { artist: "d", title: "4" });
});

test("track does not mutate the previous log", () => {
  const before = loading({ logTracks: [{ artist: "a", title: "1" }] });
  generationRun(before, { type: "track", index: 1, artist: "b", title: "2" });
  assert.strictEqual(before.logTracks.length, 1);
});

test("resolved on an empty slot changes nothing", () => {
  const before = loading({ logTracks: [{ artist: "a", title: "1" }] });
  const after = generationRun(before, { type: "resolved", index: 5, resolved: true });
  assert.deepStrictEqual(after.logTracks, before.logTracks);
});

test("resolved on a filled slot merges the flag", () => {
  const before = loading({ logTracks: [{ artist: "a", title: "1" }, { artist: "b", title: "2" }] });
  const after = generationRun(before, { type: "resolved", index: 1, resolved: false });
  assert.deepStrictEqual(after.logTracks, [
    { artist: "a", title: "1" },
    { artist: "b", title: "2", resolved: false },
  ]);
});

test("failed sets the error and bumps the tick, even for the same line twice", () => {
  const error = { message: "that's it for today", detail: null, booked: true };
  const once = generationRun(loading(), { type: "failed", error });
  const twice = generationRun(once, { type: "failed", error });
  assert.deepStrictEqual(once.error, error);
  assert.strictEqual(once.errorTick, 1);
  assert.strictEqual(twice.errorTick, 2);
});

test("a cap fails booked; an offline, dropped, plain or fault failure does not", () => {
  const cap = generationRun(loading(), {
    type: "failed",
    error: { message: "that's it for today", detail: null, booked: true },
  });
  assert.strictEqual(cap.error?.booked, true);
  for (const message of ["you look offline", "the connection dropped", "too long", "dropped the needle"]) {
    const s = generationRun(loading(), { type: "failed", error: { message, detail: null, booked: false } });
    assert.strictEqual(s.error?.booked, false);
  }
});

test("finished clears loading and keeps the error, stage and log", () => {
  const error = { message: "x", detail: null, booked: false };
  const before = loading({ stage: "resolving", logTracks: [{ artist: "a", title: "1" }], error, errorTick: 1 });
  assert.deepStrictEqual(generationRun(before, { type: "finished" }), { ...before, loading: false });
});

// ── which songs Spotify is checking ──

test("checking marks a written song, and its resolve clears the mark", () => {
  let s = loading({ stage: "resolving", logTracks: [{ artist: "a", title: "1" }, { artist: "b", title: "2" }] });
  s = generationRun(s, { type: "checking", index: 0 });
  assert.deepStrictEqual(s.logTracks[0], { artist: "a", title: "1", checking: true });
  assert.deepStrictEqual(s.logTracks[1], { artist: "b", title: "2" });
  s = generationRun(s, { type: "resolved", index: 0, resolved: true });
  assert.deepStrictEqual(s.logTracks[0], { artist: "a", title: "1", resolved: true });
});

test("checking an empty slot, or one already marked, is the same state", () => {
  const s = loading({ logTracks: [{ artist: "a", title: "1", checking: true }] });
  assert.strictEqual(generationRun(s, { type: "checking", index: 0 }), s);
  assert.strictEqual(generationRun(s, { type: "checking", index: 4 }), s);
});

// ── the waiting headline ──

const eight = (over: (i: number) => object = () => ({})) =>
  Array.from({ length: 8 }, (_, i) => ({ artist: "a", title: String(i), ...over(i) }));

test("before any event the headline reads the prompt, or the playlist when that is all", () => {
  const p = { stage: null, logTracks: [], searches: [] };
  assert.strictEqual(waitPhase(p), "starting");
  assert.strictEqual(waitHeadline(p), "Reading your prompt");
  assert.strictEqual(
    waitHeadline({ ...p, submitted: { prompt: "", seed: "Mine" } }),
    "Reading your playlist"
  );
  assert.strictEqual(
    waitHeadline({ ...p, submitted: { prompt: "rain", seed: "Mine" } }),
    "Reading your prompt"
  );
});

test("seeding reads the playlist", () => {
  const p = { stage: "seeding" as const, logTracks: [], searches: [] };
  assert.strictEqual(waitPhase(p), "seeding");
  assert.strictEqual(waitHeadline(p), "Reading your playlist");
});

test("curating with no search yet picks; with searches it counts them", () => {
  const p = { stage: "curating" as const, logTracks: [], searches: [] as string[] };
  assert.strictEqual(waitPhase(p), "searching");
  assert.strictEqual(waitHeadline(p), "Picking the songs");
  assert.strictEqual(waitHeadline({ ...p, searches: ["x"] }), "Searching Spotify · 1 search");
  assert.strictEqual(waitHeadline({ ...p, searches: ["x", "y", "z"] }), "Searching Spotify · 3 searches");
});

test("a written song makes it the writing phase, counted against eight, holes not counted", () => {
  const logTracks = [{ artist: "a", title: "1" }, undefined, { artist: "c", title: "3" }];
  const p = { stage: "curating" as const, logTracks, searches: ["x"] };
  assert.strictEqual(waitPhase(p), "writing");
  assert.strictEqual(waitHeadline(p), "Writing the card · 2 of 8");
});

test("resolving counts a found song and an unverified one as checked, of those written", () => {
  const logTracks = eight((i) => (i === 0 ? { resolved: true } : i === 1 ? { resolved: false } : i === 2 ? { checking: true } : {}));
  const p = { stage: "resolving" as const, logTracks, searches: [] };
  assert.strictEqual(waitPhase(p), "checking");
  assert.strictEqual(waitHeadline(p), "Checking each song on Spotify · 2 of 8");
});
