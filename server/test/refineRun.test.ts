// A refine run's state moves the way App's setters used to move it: a start
// clears the last error but keeps the typed text, the log grows per change
// and is ticked per resolve, the run's end clears the log but leaves the
// error up, a success empties the box, and a reset drops error and text.

import test from "node:test";
import assert from "node:assert";
import {
  canRedo,
  canUndo,
  incomingSongs,
  MAX_TAKES,
  nextTake,
  notesBehind,
  takesIdle,
  takesRun,
  trimTakes,
  refineIdle,
  refineRun,
  type RefineState,
} from "../../client/src/refineRun.ts";
import type { MixCard, Track } from "../../client/src/types.ts";
import { newRunLog } from "../../client/src/runLog.ts";

const track = (a: string, title: string): Track => ({
  artist: a,
  title,
  note: "",
  resolved: true,
  spotifyUri: `spotify:track:${a}`,
});
const V1: MixCard = { title: "x", vibe: "y", accent: "rose", threadId: "th", tracks: [track("a", "1"), track("b", "2")] };
const V2: MixCard = { ...V1, tracks: [track("a", "1"), track("d", "4")] };

const line = (index: number, artist = "a", title = "t") => ({ index, artist, title });

const running = (over: Partial<RefineState> = {}): RefineState => ({
  ...refineIdle,
  adjusting: true,
  ...over,
});

test("textChanged sets the box's text", () => {
  assert.strictEqual(refineRun(refineIdle, { type: "textChanged", text: "less 80s" }).text, "less 80s");
});

test("started clears the error, stage and log but keeps the text", () => {
  const before: RefineState = {
    text: "less 80s",
    adjusting: false,
    stage: "resolving",
    log: [line(1)],
    error: { tone: "limit", title: "x", detail: "d" },
    outcome: null,
    previous: null,
    errorTick: 1,
  };
  assert.deepStrictEqual(refineRun(before, { type: "started" }), {
    text: "less 80s",
    adjusting: true,
    stage: null,
    log: [],
    error: null,
    outcome: null,
    previous: null,
    errorTick: 1,
  });
});

test("stage sets the stage, and the same stage twice is the same state", () => {
  const s = refineRun(running(), { type: "stage", stage: "adjusting" });
  assert.strictEqual(s.stage, "adjusting");
  assert.strictEqual(refineRun(s, { type: "stage", stage: "adjusting" }), s);
});

test("change appends a log line, without mutating the old log", () => {
  const before = running({ log: [line(0)] });
  const after = refineRun(before, { type: "change", line: line(3, "b", "u") });
  assert.deepStrictEqual(after.log, [line(0), line(3, "b", "u")]);
  assert.deepStrictEqual(before.log, [line(0)]);
});

test("resolved marks every line with that index and no other", () => {
  const before = running({ log: [line(2), line(5), line(2)] });
  const after = refineRun(before, { type: "resolved", index: 2, resolved: false });
  assert.deepStrictEqual(after.log, [
    { ...line(2), resolved: false },
    line(5),
    { ...line(2), resolved: false },
  ]);
});

test("succeeded empties the box, keeps which songs changed, what they replaced, and the card sent", () => {
  const s = refineRun(running({ text: "less 80s" }), { type: "succeeded", before: V1, after: V2, typed: true, take: 2, parentTake: 1 });
  assert.strictEqual(s.text, "");
  assert.deepStrictEqual(s.outcome, {
    kind: "changed",
    ids: ["spotify:track:d"],
    replaced: [{ id: "spotify:track:d", was: { artist: "b", title: "2" } }],
    result: V2,
    typed: true,
    take: 2,
    parentTake: 1,
  });
  // the very object, for undo
  assert.strictEqual(s.previous, V1);
});

test("replacing a song leaves the note being typed in the box", () => {
  const s = refineRun(running({ text: "more brass" }), { type: "succeeded", before: V1, after: V2, typed: false, take: 2, parentTake: 1 });
  assert.strictEqual(s.text, "more brass");
});

test("the outcome outlives the run's end, and the next run clears it", () => {
  const done = refineRun(refineRun(running(), { type: "succeeded", before: V1, after: V2, typed: true, take: 2, parentTake: 1 }), { type: "finished" });
  assert.strictEqual(done.outcome?.kind, "changed");
  const next = refineRun(done, { type: "started" });
  assert.strictEqual(next.outcome, null);
  // still the card before the refine whose result is on screen
  assert.strictEqual(next.previous, V1);
});

test("undo is offered after a typed refine, only while its result is the card on screen", () => {
  const done = refineRun(refineRun(running(), { type: "succeeded", before: V1, after: V2, typed: true, take: 2, parentTake: 1 }), { type: "finished" });
  assert.strictEqual(canUndo(done, V2), true);
  // a drag or any other edit is a new card object: undo would discard it
  assert.strictEqual(canUndo(done, { ...V2, tracks: [...V2.tracks].reverse() }), false);
  assert.strictEqual(canUndo(done, null), false);
  // not mid-run, and not after a row's replace
  assert.strictEqual(canUndo({ ...done, adjusting: true }, V2), false);
  const swapped = refineRun(running(), { type: "succeeded", before: V1, after: V2, typed: false, take: 2, parentTake: 1 });
  assert.strictEqual(canUndo(refineRun(swapped, { type: "finished" }), V2), false);
});

test("undo then redo: one level each, the very objects, and any edit ends the offer", () => {
  const done = refineRun(refineRun(running(), { type: "succeeded", before: V1, after: V2, typed: true, take: 2, parentTake: 1 }), { type: "finished" });
  const undone = refineRun(done, { type: "undone" });
  assert.ok(undone.outcome?.kind === "undone");
  assert.strictEqual(undone.outcome.redo, V2);
  assert.strictEqual(undone.outcome.take, 2);
  // the card before is kept: redo is offered while it is the card on screen
  assert.strictEqual(undone.previous, V1);
  assert.strictEqual(canUndo(undone, V1), false);
  assert.strictEqual(canRedo(undone, V1), true);
  assert.strictEqual(canRedo(undone, { ...V1 }), false, "a drag after the undo ends it");
  assert.strictEqual(canRedo({ ...undone, adjusting: true }, V1), false);
  const redone = refineRun(undone, { type: "redone" });
  assert.ok(redone.outcome?.kind === "changed");
  assert.strictEqual(redone.outcome.result, V2);
  assert.strictEqual(redone.outcome.redone, true);
  assert.deepStrictEqual(redone.outcome.ids, ["spotify:track:d"]);
  assert.strictEqual(canUndo(redone, V2), true);
  assert.strictEqual(canRedo(redone, V2), false);
  // nothing to undo or redo is no change
  assert.strictEqual(refineRun(refineIdle, { type: "undone" }), refineIdle);
  assert.strictEqual(refineRun(done, { type: "redone" }), done);
  // a new refine after an undo clears both
  assert.strictEqual(canRedo(refineRun(undone, { type: "started" }), V1), false);
});

test("reset drops the outcome too", () => {
  const changed = refineRun(running(), { type: "succeeded", before: V1, after: V2, typed: true, take: 2, parentTake: 1 });
  assert.strictEqual(refineRun(changed, { type: "reset" }).outcome, null);
  assert.strictEqual(refineRun(changed, { type: "reset" }).previous, null);
});

test("failed sets the notice as given", () => {
  const error = { tone: "error" as const, title: "nope", body: "try", detail: "upstream" };
  assert.deepStrictEqual(refineRun(running(), { type: "failed", error }).error, error);
});

test("finished clears adjusting, stage and log but keeps the error and text", () => {
  const error = { tone: "error" as const, title: "nope" };
  const before = running({ text: "less 80s", stage: "resolving", log: [line(1)], error });
  assert.deepStrictEqual(refineRun(before, { type: "finished" }), {
    text: "less 80s",
    adjusting: false,
    stage: null,
    log: [],
    error,
    outcome: null,
    previous: null,
    errorTick: 0,
  });
});

test("every failure bumps the tick, so the same line twice still scrolls into view", () => {
  const error = { tone: "limit" as const, title: "capped" };
  const once = refineRun(running(), { type: "failed", error });
  const twice = refineRun(once, { type: "failed", error });
  assert.strictEqual(once.errorTick, 1);
  assert.strictEqual(twice.errorTick, 2);
  assert.strictEqual(refineRun(twice, { type: "reset" }).errorTick, 2);
});

test("reset clears the error and the text", () => {
  const before: RefineState = {
    ...refineIdle,
    text: "less 80s",
    error: { tone: "error", title: "nope", detail: "d" },
  };
  assert.deepStrictEqual(refineRun(before, { type: "reset" }), refineIdle);
});

// The card marks a row only when a change line names its place with a
// different song: rows with no line stay unmarked, the last line for a place
// wins, a line naming the song already there (a rewritten note) marks
// nothing, and a line past the card's end marks no row.
test("incomingSongs marks exactly the rows a change line replaces", () => {
  const tracks = [
    { artist: "A", title: "one" },
    { artist: "B", title: "two" },
    { artist: "C", title: "three" },
  ];
  assert.deepStrictEqual(incomingSongs([], tracks), [null, null, null]);
  const log = [line(1, "X", "first"), line(1, "Y", "second"), line(2, " c ", "THREE"), line(7, "Z", "z")];
  assert.deepStrictEqual(incomingSongs(log, tracks), [null, line(1, "Y", "second"), null]);
});

// ── takes ──

test("takes: make, refine, undo, a new refine numbers on, redo; the last few are kept", () => {
  const make = { ...newRunLog("make", 1, "p"), status: "done" as const };
  let t = takesRun(takesIdle, { type: "make", run: make });
  assert.deepStrictEqual([t.current, nextTake(t)], [1, 2]);
  // the same take 1 gaining its keys replaces itself, nothing else moves
  const keyed = { ...make, trackKeys: ["k"] };
  t = takesRun(t, { type: "make", run: keyed });
  assert.strictEqual(t.runs[0], keyed);
  const r2 = { ...newRunLog("refine", 2, "less 80s"), status: "done" as const };
  t = takesRun(t, { type: "refined", run: r2, parent: 1 });
  assert.deepStrictEqual([t.current, t.parents[2]], [2, 1]);
  t = takesRun(t, { type: "undone", take: 2, backTo: 1 });
  assert.deepStrictEqual([t.current, t.undone], [1, [2]]);
  t = takesRun(t, { type: "redone", take: 2 });
  assert.deepStrictEqual([t.current, t.undone], [2, []]);
  t = takesRun(t, { type: "undone", take: 2, backTo: 1 });
  assert.strictEqual(nextTake(t), 3, "history is runs, not a stack");
  for (let n = 3; n < 3 + MAX_TAKES; n++) {
    t = takesRun(t, { type: "refined", run: { ...newRunLog("refine", n, "x"), status: "done" as const }, parent: n - 1 });
  }
  assert.strictEqual(t.runs.length, MAX_TAKES);
  assert.strictEqual(takesRun(t, { type: "reset" }), takesIdle);
  // a restored card with no record still numbers its first refine take 2
  assert.strictEqual(nextTake(takesIdle), 2);
});

// R2 (2026-11-29 panel round 3): the sixth take used to drop take 1, and App's
// take-1 effect then started the takes over
const done = (kind: "make" | "refine" | "replace", take: number) => ({ ...newRunLog(kind, take, kind === "refine" ? `note ${take}` : ""), status: "done" as const });

test("takes: six or more refines keep take 1, number on, and undo/redo still land", () => {
  const make = done("make", 1);
  let t = takesRun(takesIdle, { type: "make", run: make });
  for (let n = 2; n <= 8; n++) {
    t = takesRun(t, { type: "refined", run: done(n % 2 ? "replace" : "refine", n), parent: n - 1 });
    assert.strictEqual(t.runs[0], make, `take 1 kept after take ${n}`);
    assert.ok(t.runs.length <= MAX_TAKES);
    assert.strictEqual(t.current, n);
    assert.strictEqual(nextTake(t), n + 1);
  }
  assert.deepStrictEqual(t.runs.map((r) => r.take), [1, 5, 6, 7, 8]);
  // App's effect sees the same make run again (its keys land late): nothing resets
  assert.strictEqual(takesRun(t, { type: "make", run: make }), t);
  const keyed = { ...make, trackKeys: ["k"] };
  const t2 = takesRun(t, { type: "make", run: keyed });
  assert.deepStrictEqual([t2.runs[0], t2.current, t2.runs.length], [keyed, 8, MAX_TAKES]);
  // undo take 8, redo it: still all there, the same numbers
  t = takesRun(t, { type: "undone", take: 8, backTo: 7 });
  assert.deepStrictEqual([t.current, t.undone, nextTake(t)], [7, [8], 9]);
  t = takesRun(t, { type: "redone", take: 8 });
  assert.deepStrictEqual([t.current, t.undone, t.runs.map((r) => r.take)], [8, [], [1, 5, 6, 7, 8]]);
});

test("the card's refine note outlives the record of its run", () => {
  // a guest's day: one refine, then all five replaces
  let t = takesRun(takesIdle, { type: "make", run: done("make", 1) });
  t = takesRun(t, { type: "refined", run: done("refine", 2), parent: 1 });
  for (let n = 3; n <= 7; n++) t = takesRun(t, { type: "refined", run: done("replace", n), parent: n - 1 });
  assert.ok(!t.runs.some((r) => r.take === 2));
  assert.deepStrictEqual(notesBehind(t), ["note 2"]);
});

test("notesBehind follows the card's own chain: an undone take is off it", () => {
  let t = takesRun(takesIdle, { type: "make", run: done("make", 1) });
  t = takesRun(t, { type: "refined", run: done("refine", 2), parent: 1 });
  t = takesRun(t, { type: "undone", take: 2, backTo: 1 });
  assert.deepStrictEqual(notesBehind(t), []);
  t = takesRun(t, { type: "refined", run: done("refine", 3), parent: 1 });
  t = takesRun(t, { type: "refined", run: done("refine", 4), parent: 3 });
  assert.deepStrictEqual(notesBehind(t), ["note 3", "note 4"]);
  // a stored chain that loops ends
  assert.deepStrictEqual(notesBehind({ ...t, parents: { 3: 4, 4: 3 } }), ["note 3", "note 4"]);
});

test("takes: the take on the card survives an undo loop that would push it out", () => {
  let t = takesRun(takesIdle, { type: "make", run: done("make", 1) });
  t = takesRun(t, { type: "refined", run: done("refine", 2), parent: 1 });
  // refine from take 2 and undo it, again and again: take 2 stays on the card
  for (let n = 3; n <= 9; n++) {
    t = takesRun(t, { type: "refined", run: done("refine", n), parent: 2 });
    t = takesRun(t, { type: "undone", take: n, backTo: 2 });
    assert.strictEqual(t.current, 2);
    assert.ok(t.runs.some((r) => r.take === 2), `take 2 kept after undoing take ${n}`);
    assert.ok(t.runs.some((r) => r.kind === "make"));
    assert.strictEqual(nextTake(t), n + 1, "numbers never repeat");
  }
  assert.ok(t.runs.length <= MAX_TAKES);
});

test("trimTakes: make, current and newest always; then newest first, undone last", () => {
  const runs = [1, 2, 3, 4, 5, 6, 7].map((n) => done(n === 1 ? "make" : "refine", n));
  const takes = (rs: { take: number }[]) => rs.map((r) => r.take);
  assert.deepStrictEqual(takes(trimTakes(runs, 7, [])), [1, 4, 5, 6, 7]);
  assert.deepStrictEqual(takes(trimTakes(runs, 2, [])), [1, 2, 5, 6, 7]);
  assert.deepStrictEqual(takes(trimTakes(runs, 3, [6, 5])), [1, 2, 3, 4, 7]);
  assert.strictEqual(trimTakes(runs.slice(0, 4), 4, []).length, 4, "under the cap: untouched");
  // no make run at all (a restored card made before run records): still five
  assert.deepStrictEqual(takes(trimTakes(runs.slice(1), 7, [])), [3, 4, 5, 6, 7]);
});
