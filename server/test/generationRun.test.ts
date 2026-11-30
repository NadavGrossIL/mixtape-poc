// A generate run's state moves the way the waiting screen needs it to
// (2026-11-29): a start clears the last run and its halt, and opens a new
// run log on the run's clock; songs land on the sleeve by index in any order
// and holes stay holes; a resolve only ticks a song that landed; `done`
// leaves the run finishing (STOP gone) with its log ended at that
// instant; a stop or failure after work HALTS — the sleeve, the log and a
// Notice stay — while one before any work goes home with the Notice. The
// waiting headline is the phase only, and the counts line holds the
// numbers, each from the moment its fact exists.

import test from "node:test";
import assert from "node:assert";
import {
  didWork,
  generationIdle,
  generationRun,
  phoneLogLine,
  waitCounts,
  waitHeadline,
  waitPhase,
  liveStep,
  type GenerationAction,
  type GenerationState,
} from "../../client/src/generationRun.ts";
import { CapError, PlainError } from "../../client/src/sse.ts";
import { classifyRunFailure } from "../../client/src/runFailure.ts";
import { endWord, newRunLog, runLogReducer, type RunLogEvent } from "../../client/src/runLog.ts";

const loading = (over: Partial<GenerationState> = {}): GenerationState => ({
  ...generationIdle,
  loading: true,
  ...over,
});
const steps = (s: GenerationState, actions: GenerationAction[]) => actions.reduce(generationRun, s);
const started = () => generationRun(generationIdle, { type: "started", prompt: "rain", seed: null, at: 1000 });

// ── the reducer ──

test("started clears the last run, its halt and its error, keeps the tick, and opens a new log", () => {
  const before: GenerationState = {
    ...generationIdle,
    stage: "resolving",
    logTracks: [{ artist: "a", title: "t", resolved: true }],
    submitted: { prompt: "last time", seed: "Old Crate" },
    error: { tone: "error", title: "x" },
    halted: { kind: "stopped", notice: { tone: "stopped", title: "y" }, written: 1, phase: "writing" },
    errorTick: 4,
    finishing: true,
  };
  const s = generationRun(before, { type: "started", prompt: " rain on the window ", seed: null, at: 1234 });
  assert.strictEqual(s.loading, true);
  assert.strictEqual(s.stage, null);
  assert.deepStrictEqual(s.logTracks, []);
  assert.strictEqual(s.error, null);
  assert.strictEqual(s.halted, null);
  assert.strictEqual(s.finishing, false);
  assert.strictEqual(s.errorTick, 4);
  assert.strictEqual(s.startedAt, 1234);
  assert.deepStrictEqual(s.submitted, { prompt: "rain on the window", seed: null });
  assert.strictEqual(s.run?.kind, "make");
  assert.strictEqual(s.run?.take, 1);
  assert.strictEqual(s.run?.ask, "rain on the window");
  assert.strictEqual(s.run?.status, "running");
});

test("what was sent stays put through the run and after it", () => {
  let s = generationRun(generationIdle, { type: "started", prompt: "slow coffee", seed: "Sunday" });
  s = generationRun(s, { type: "stage", stage: "curating" });
  s = generationRun(s, { type: "log", event: { type: "search", id: 1, query: "nils frahm", at: 10, arrival: 50 } });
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

test("the log keeps every search the curator asked, repeats included", () => {
  const s = steps(started(), [
    { type: "log", event: { type: "search", id: 1, query: "bon iver", at: 100, arrival: 150 } },
    { type: "log", event: { type: "search", id: 2, query: "bon iver", at: 110, arrival: 160 } },
  ]);
  assert.deepStrictEqual(
    s.run?.searches.map((x) => [x.id, x.query]),
    [
      [1, "bon iver"],
      [2, "bon iver"],
    ]
  );
});

test("a log event with no run open is the same state", () => {
  const s = loading();
  assert.strictEqual(generationRun(s, { type: "log", event: { type: "curating", arrival: 1 } }), s);
});

test("seeding sets the stage; stage twice is the same state", () => {
  assert.strictEqual(generationRun(loading(), { type: "seeding" }).stage, "seeding");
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

test("track does not mutate the previous rows", () => {
  const before = loading({ logTracks: [{ artist: "a", title: "1" }] });
  generationRun(before, { type: "track", index: 1, artist: "b", title: "2" });
  assert.strictEqual(before.logTracks.length, 1);
});

test("resolved on an empty slot changes nothing; on a filled one it merges the flag", () => {
  const before = loading({ logTracks: [{ artist: "a", title: "1" }, { artist: "b", title: "2" }] });
  assert.deepStrictEqual(generationRun(before, { type: "resolved", index: 5, resolved: true }).logTracks, before.logTracks);
  assert.deepStrictEqual(generationRun(before, { type: "resolved", index: 1, resolved: false }).logTracks, [
    { artist: "a", title: "1" },
    { artist: "b", title: "2", resolved: false },
  ]);
});

test("checking marks a written song, and its resolve clears the mark", () => {
  let s = loading({ stage: "resolving", logTracks: [{ artist: "a", title: "1" }, { artist: "b", title: "2" }] });
  s = generationRun(s, { type: "checking", index: 0 });
  assert.deepStrictEqual(s.logTracks[0], { artist: "a", title: "1", checking: true });
  s = generationRun(s, { type: "resolved", index: 0, resolved: true });
  assert.deepStrictEqual(s.logTracks[0], { artist: "a", title: "1", resolved: true });
  assert.strictEqual(generationRun(s, { type: "checking", index: 4 }), s);
});

test("done leaves the run finishing; the card's arrival ends loading and the finishing", () => {
  let s = steps(started(), [{ type: "log", event: { type: "end", status: "done", arrival: 25400 } }, { type: "done" }]);
  assert.strictEqual(s.finishing, true);
  assert.strictEqual(s.loading, true);
  assert.strictEqual(s.run?.status, "done");
  s = generationRun(s, { type: "finished", ok: true });
  assert.strictEqual(s.finishing, false);
  assert.strictEqual(s.loading, false);
  assert.strictEqual(s.halted, null);
  // the log outlives the run: it is take 1's record
  assert.strictEqual(s.run?.totalMs, 25400);
});

// ── stop and failure: keep the work ──

const worked = () =>
  steps(started(), [
    { type: "stage", stage: "curating" },
    { type: "log", event: { type: "curating", arrival: 300 } },
    { type: "log", event: { type: "search", id: 1, query: "toro y moi", at: 800, arrival: 900 } },
    { type: "log", event: { type: "searched", id: 1, outcome: "results", cached: false, count: 10, at: 1600, arrival: 1700 } },
    { type: "track", index: 0, artist: "Toro y Moi", title: "Ordinary Pleasure" },
    { type: "log", event: { type: "write", index: 0, artist: "Toro y Moi", title: "Ordinary Pleasure", arrival: 9000 } },
  ]);

test("a stop after work halts: the run is kept, ended where it stopped, with a Notice", () => {
  let s = generationRun(worked(), { type: "failed", failure: { kind: "aborted" }, limited: true, arrival: 21500 });
  s = generationRun(s, { type: "finished", ok: false });
  assert.strictEqual(s.loading, false);
  assert.strictEqual(s.error, null);
  assert.strictEqual(s.halted?.kind, "stopped");
  assert.strictEqual(s.halted?.written, 1);
  assert.strictEqual(s.halted?.phase, "writing");
  assert.strictEqual(s.halted?.notice.title, "Stopped at 1 of 8 — nothing was saved.");
  assert.strictEqual(s.run?.status, "stopped");
  assert.strictEqual(s.run?.totalMs, 21400); // arrival − skew (100)
  // the sleeve's rows stay as they ended
  assert.deepStrictEqual(s.logTracks[0], { artist: "Toro y Moi", title: "Ordinary Pleasure" });
  assert.strictEqual(s.errorTick, 1);
});

test("a failure after work halts with the failure's cause", () => {
  const s = generationRun(worked(), {
    type: "failed",
    failure: { kind: "fault", code: "curator-busy", detail: null },
    limited: false,
    arrival: 12000,
  });
  assert.strictEqual(s.halted?.kind, "failed");
  assert.strictEqual(s.halted?.notice.title, "The AI service we use is rate-limiting us — our side, not yours.");
  assert.strictEqual(s.run?.status, "failed");
});

test("a stop or failure before any work goes home with the Notice: nothing to keep", () => {
  // curating alone is not work
  const early = steps(started(), [
    { type: "stage", stage: "curating" },
    { type: "log", event: { type: "curating", arrival: 300 } },
  ]);
  const stop = generationRun(early, { type: "failed", failure: { kind: "aborted" }, limited: true, arrival: 2000 });
  assert.strictEqual(stop.halted, null);
  assert.strictEqual(stop.error?.title, "Stopped before it started.");
  assert.strictEqual(stop.error?.body, "It still counts toward today's mixtapes.");
  // the owner has no allowance to be told about
  const owner = generationRun(early, { type: "failed", failure: { kind: "aborted" }, limited: false, arrival: 2000 });
  assert.strictEqual(owner.error?.body, undefined);
  // a cap: refused before the stream
  const cap = generationRun(started(), {
    type: "failed",
    failure: { kind: "cap", error: new CapError("sorry"), code: "cap-mixtape", detail: null },
    limited: true,
    arrival: 120,
  });
  assert.strictEqual(cap.halted, null);
  assert.strictEqual(cap.error?.tone, "limit");
  assert.strictEqual(cap.errorTick, 1);
});

test("every failure bumps the tick, even for the same words twice", () => {
  const f = { type: "failed" as const, failure: { kind: "offline" as const }, limited: true, arrival: 10 };
  const once = generationRun(started(), f);
  const twice = generationRun(generationRun(once, { type: "started", prompt: "x", seed: null }), f);
  assert.strictEqual(once.errorTick, 1);
  assert.strictEqual(twice.errorTick, 2);
});

test("dismiss clears the halt and the error; a new start clears them too", () => {
  const halted = generationRun(
    generationRun(worked(), { type: "failed", failure: { kind: "aborted" }, limited: true, arrival: 21500 }),
    { type: "finished" }
  );
  const s = generationRun(halted, { type: "dismiss" });
  assert.strictEqual(s.halted, null);
  assert.strictEqual(s.error, null);
  assert.strictEqual(generationRun(halted, { type: "started", prompt: "again", seed: null }).halted, null);
});

test("didWork: a search or a song, never seeding or curating alone", () => {
  assert.strictEqual(didWork(null), false);
  assert.strictEqual(didWork(started().run), false);
  assert.strictEqual(didWork(worked().run), true);
});

// ── the waiting headline and counts ──

const eight = (over: (i: number) => object = () => ({})) =>
  Array.from({ length: 8 }, (_, i) => ({ artist: "a", title: String(i), ...over(i) }));

test("before any event the headline reads the prompt, or the playlist when that is all", () => {
  const p = { stage: null, logTracks: [], searches: [] };
  assert.strictEqual(waitPhase(p), "starting");
  assert.strictEqual(waitHeadline(p), "Reading your prompt");
  assert.strictEqual(waitHeadline({ ...p, submitted: { prompt: "", seed: "Mine" } }), "Reading your playlist");
  assert.strictEqual(waitHeadline({ ...p, submitted: { prompt: "rain", seed: "Mine" } }), "Reading your prompt");
  assert.strictEqual(waitCounts(p), "waiting for the model");
});

test("seeding reads the playlist", () => {
  const p = { stage: "seeding" as const, logTracks: [], searches: [] };
  assert.strictEqual(waitPhase(p), "seeding");
  assert.strictEqual(waitHeadline(p), "Reading your playlist");
});

// T1 (2026-11-29, second pass): the headline names the lane doing the work.
// Model time is never called "searching": that was the untrue label.
const live = (events: RunLogEvent[]) => events.reduce(runLogReducer, newRunLog("make", 1, "rain"));
const A = (at: number) => ({ at, arrival: at + 100 });

test("an older server (no model calls): before the first song the curator is picking, never 'searching'", () => {
  const p = { stage: "curating" as const, logTracks: [], searchCount: 0 };
  assert.strictEqual(waitHeadline(p), "Picking the songs");
  assert.strictEqual(waitCounts(p), "waiting for the model");
  assert.strictEqual(waitHeadline({ ...p, searchCount: 7 }), "Picking the songs");
  assert.strictEqual(waitCounts({ ...p, searchCount: 1 }), "1 search");
  assert.strictEqual(waitCounts({ ...p, searchCount: 7 }), "7 searches");
});

test("a model call out is thinking; searches in flight are searching; the call is counted", () => {
  const thinking = live([{ type: "curating", ...A(50) }, { type: "round", n: 1, ...A(60) }]);
  const p = { stage: "curating" as const, logTracks: [], run: thinking };
  assert.strictEqual(liveStep(p), "thinking");
  // the headline names the phase, not the round: it never flips per round
  assert.strictEqual(waitHeadline(p), "Picking the songs");
  assert.strictEqual(waitCounts(p), "model call 1");
  const searching = live([
    { type: "round", n: 1, ...A(60) },
    { type: "rounded", n: 1, ms: 4000, searches: 2, ...A(4060) },
    { type: "search", id: 1, query: "Nick Drake", ...A(4070) },
    { type: "search", id: 2, query: "Bon Iver", ...A(4071) },
    { type: "searched", id: 1, outcome: "results", cached: false, count: 10, ...A(4400) },
  ]);
  const q = { ...p, run: searching };
  assert.strictEqual(waitHeadline(q), "Picking the songs");
  assert.strictEqual(waitCounts(q), "model call 1 · 2 searches");
  // both answered, the next call not yet out: the step about to follow holds
  const answered = runLogReducer(searching, { type: "searched", id: 2, outcome: "results", cached: true, count: 10, ...A(4500) });
  assert.strictEqual(waitHeadline({ ...p, run: answered }), "Picking the songs");
  const next = runLogReducer(answered, { type: "round", n: 2, ...A(4510) });
  assert.strictEqual(waitHeadline({ ...p, run: next }), "Picking the songs");
  assert.strictEqual(waitCounts({ ...p, run: next }), "model call 2 · 2 searches");
});

test("a written song makes it the writing phase, counted against eight, holes not counted", () => {
  const logTracks = [{ artist: "a", title: "1" }, undefined, { artist: "c", title: "3" }];
  const p = { stage: "curating" as const, logTracks, searchCount: 7 };
  assert.strictEqual(waitPhase(p), "writing");
  assert.strictEqual(waitHeadline(p), "Writing the card");
  assert.strictEqual(waitCounts(p), "7 searches · 2 of 8 written");
});

// S1: the headline and counts say what the sleeve beside them shows, through
// the paced reveal, and "Checked" only once every mark is down
test("checking counts follow the sleeve's shown marks, found and unverified alike", () => {
  const logTracks = eight((i) => (i === 0 ? { resolved: true } : i === 1 ? { resolved: false } : i === 2 ? { checking: true } : {}));
  const p = { stage: "resolving" as const, logTracks, searchCount: 7 };
  assert.strictEqual(waitPhase(p), "checking");
  assert.strictEqual(waitHeadline(p), "Checking on Spotify");
  assert.strictEqual(waitCounts(p), "7 searches · 8 written · 2 of 8 checked · 1 unverified");
  const found = { ...p, logTracks: eight((i) => (i < 3 ? { resolved: true } : {})) };
  assert.strictEqual(waitCounts(found), "7 searches · 8 written · 3 of 8 checked");
});

test("finishing: still checking while the sleeve's marks go down, checked once all are", () => {
  const half = { stage: "resolving" as const, logTracks: eight((i) => (i < 3 ? { resolved: true } : {})), searchCount: 7, finishing: true };
  assert.strictEqual(waitHeadline(half), "Checking on Spotify");
  assert.strictEqual(waitCounts(half), "7 searches · 8 written · 3 of 8 checked");
  const all = { ...half, logTracks: eight(() => ({ resolved: true })) };
  assert.strictEqual(waitHeadline(all), "All 8 on Spotify");
  const missed = { ...half, logTracks: eight((i) => ({ resolved: i !== 4 })) };
  assert.strictEqual(waitHeadline(missed), "7 of 8 on Spotify");
  assert.strictEqual(waitCounts(all), "7 searches · 8 written · 8 of 8 checked");
});

test("the phone's log line says the step in the log's voice, with the count", () => {
  assert.strictEqual(phoneLogLine({ stage: "curating", logTracks: [], searchCount: 3 }), "picking the songs · 3 searches");
  assert.strictEqual(
    phoneLogLine({ stage: "curating", logTracks: [], run: live([{ type: "round", n: 1, ...A(60) }]) }),
    "the model is thinking"
  );
  assert.strictEqual(
    phoneLogLine({ stage: "curating", logTracks: [{ artist: "a", title: "1" }], searchCount: 3 }),
    "writing the card · 1 of 8"
  );
});

// S3: a deadline is one cause in every place: the run log ends "Timed out"
test("a deadline failure keeps its cause on the halt and on the log's end", () => {
  const failure = classifyRunFailure(Object.assign(new Error("took too long"), { failureCode: "deadline" }), true);
  const s = steps(worked(), [{ type: "failed", failure, limited: true, arrival: 11000 }]);
  assert.strictEqual(s.halted?.cause, "deadline");
  assert.strictEqual(s.run?.cause, "deadline");
  assert.strictEqual(endWord(s.run!), "Timed out");
  const stopped = steps(worked(), [{ type: "failed", failure: { kind: "aborted" }, limited: true, arrival: 11000 }]);
  assert.strictEqual(stopped.halted?.cause, null);
  assert.strictEqual(endWord(stopped.run!), "Stopped");
});

// R4: the run keeps the mode it was sent with
test("the run's own mode is kept with what was sent", () => {
  const s = generationRun(generationIdle, { type: "started", prompt: "rain", seed: null, at: 1, mode: "jam" });
  assert.strictEqual(s.submitted?.mode, "jam");
  assert.strictEqual(started().submitted?.mode, undefined);
});

// the design brief (2026-11-29): the headline only moves forward. A live run
// showed a first commit the check sent back ("Chose the songs; the check
// sent some back"): the model wrote again after Spotify's check had begun.
test("the headline never goes back: a check that sends songs back keeps it on checking", () => {
  const run = live([
    { type: "curating", ...A(0) },
    { type: "round", n: 1, ...A(10) },
    { type: "write", index: 0, artist: "a", title: "1", ...A(300) },
    { type: "rounded", n: 1, committed: true, ...A(800) },
    { type: "checking", ...A(810) },
    { type: "check", index: 0, resolved: false, ...A(900) },
    { type: "round", n: 2, ...A(950) },
  ]);
  const order = ["Reading your prompt", "Picking the songs", "Writing the card", "Checking on Spotify"];
  const seen = [
    waitHeadline({ stage: null, logTracks: [], run: live([]) }),
    waitHeadline({ stage: "curating", logTracks: [], run: live([{ type: "round", n: 1, ...A(10) }]) }),
    waitHeadline({ stage: "curating", logTracks: [{ artist: "a", title: "1" }], run: live([{ type: "round", n: 1, ...A(10) }]) }),
    waitHeadline({ stage: "resolving", logTracks: [{ artist: "a", title: "1", checking: true }], run }),
    // sent back: the server is curating again and a new song is being written
    waitHeadline({ stage: "curating", logTracks: [{ artist: "a", title: "1", resolved: false }], run }),
  ];
  const ranks = seen.map((h) => order.indexOf(h));
  assert.ok(ranks.every((r) => r >= 0), seen.join(" / "));
  for (let i = 1; i < ranks.length; i++) assert.ok(ranks[i]! >= ranks[i - 1]!, seen.join(" → "));
});

test("a refunded failure halts with the didn't-count line for a guest", () => {
  const s = generationRun(worked(), {
    type: "failed",
    failure: { kind: "plain", error: new PlainError("busy"), code: "curator-busy", detail: null, refunded: true },
    limited: true,
    arrival: 12000,
  });
  assert.strictEqual(s.halted?.notice.body, "Try again in a minute. This one didn't count toward today's mixtapes.");
});
