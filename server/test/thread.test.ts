// The thread's pure half (client/src/thread.ts, 2026-11-30, Stage C): which
// (song, search) pairs a hover or the roll call draws, and the path's shape —
// an off-screen end runs to the viewport's edge and fades, both off draws
// nothing, a song picked without a search draws nothing.

import test from "node:test";
import assert from "node:assert";
import { type RunLog, newRunLog } from "../../client/src/runLog.ts";
import { edgePoint, hoverPairs, matrixAngle, rollCallPairs, runIdentity, threadPath } from "../../client/src/thread.ts";

const make = (over: Partial<RunLog> = {}): RunLog => ({
  ...newRunLog("make", 1, "rain"),
  status: "done",
  trackKeys: ["k0", "k1", "k2", "k3"],
  sources: [
    { index: 2, source: "search", from: [5, 3] },
    { index: 0, source: "search", from: [1] },
    { index: 1, source: "earlier", from: [] },
    { index: 3, source: "search", from: [3] },
  ],
  ...over,
});

test("a card row draws to each search it came from; a song with no search draws nothing", () => {
  const log = make();
  assert.deepStrictEqual(hoverPairs(log, { kind: "track", key: "k2" }), [
    { key: "k2", id: 3 },
    { key: "k2", id: 5 },
  ]);
  assert.deepStrictEqual(hoverPairs(log, { kind: "track", key: "k1" }), []);
  assert.deepStrictEqual(hoverPairs(log, { kind: "track", key: "nope" }), []);
  assert.deepStrictEqual(hoverPairs(null, { kind: "track", key: "k0" }), []);
  assert.deepStrictEqual(hoverPairs(log, null), []);
});

test("a search draws to every song it led to, and another take's search to none", () => {
  const log = make();
  assert.deepStrictEqual(hoverPairs(log, { kind: "search", take: 1, id: 3 }), [
    { key: "k2", id: 3 },
    { key: "k3", id: 3 },
  ]);
  assert.deepStrictEqual(hoverPairs(log, { kind: "search", take: 2, id: 3 }), []);
});

test("the roll call: one line per song to its first search, in card order; a refine claims only its rows", () => {
  assert.deepStrictEqual(rollCallPairs(make()), [
    { key: "k0", id: 1 },
    { key: "k2", id: 3 },
    { key: "k3", id: 3 },
  ]);
  const refine = make({ ...newRunLog("refine", 2, "slower"), status: "done", trackKeys: ["k0", "k1", "k2", "k3"], changed: [3] });
  refine.sources = [
    { index: 0, source: "search", from: [1] },
    { index: 3, source: "search", from: [2] },
  ];
  assert.deepStrictEqual(rollCallPairs(refine), [{ key: "k3", id: 2 }]);
  assert.deepStrictEqual(rollCallPairs(make({ sources: null })), []);
  assert.deepStrictEqual(rollCallPairs(null), []);
  // hostile sources: no throw, nothing drawn
  assert.deepStrictEqual(rollCallPairs(make({ sources: [{ index: -1, source: "search", from: [1] }, { index: 0, source: "search", from: null as unknown as number[] }] })), []);
  assert.strictEqual(runIdentity(make()), "make|1|rain");
});

test("the path: both ends on screen runs through the gutter; one off fades at the edge; both off is nothing", () => {
  const H = 900;
  const both = threadPath({ x: 760, y: 300 }, { x: 830, y: 500 }, 790, H);
  assert.ok(both);
  assert.strictEqual(both.fade, null);
  assert.strictEqual(both.ends.length, 2);
  assert.match(both.d, /^M760 300H784Q790 300 790 306V494Q790 500 796 500H830$/);

  const below = threadPath({ x: 760, y: 1200 }, { x: 830, y: 500 }, 790, H);
  assert.ok(below);
  assert.deepStrictEqual(below.fade, { x: 790, y1: 868, y2: 900 });
  assert.deepStrictEqual(below.ends, [{ x: 830, y: 500 }]);
  assert.ok(below.d.endsWith("V900"), below.d);

  const above = threadPath({ x: 760, y: 200 }, { x: 830, y: -40 }, 790, H);
  assert.ok(above);
  assert.deepStrictEqual(above.fade, { x: 790, y1: 32, y2: 0 });
  assert.ok(above.d.endsWith("V0"), above.d);

  assert.strictEqual(threadPath({ x: 760, y: -10 }, { x: 830, y: 1000 }, 790, H), null);
  assert.strictEqual(threadPath({ x: 760, y: -10 }, { x: 830, y: -300 }, 790, H), null);

  // the same height: a straight line, no NaN
  const flat = threadPath({ x: 760, y: 300 }, { x: 830, y: 300 }, 790, H);
  assert.ok(flat && !/NaN/.test(flat.d), flat?.d);
});

test("the tilt: an edge point follows the card's rotation", () => {
  const a = -0.4 * (Math.PI / 180);
  assert.ok(Math.abs(matrixAngle(`matrix(${Math.cos(a)}, ${Math.sin(a)}, ${-Math.sin(a)}, ${Math.cos(a)}, 0, 0)`) - a) < 1e-9);
  assert.strictEqual(matrixAngle("none"), 0);
  assert.strictEqual(matrixAngle("matrix(nope)"), 0);
  const r = edgePoint(500, 400, 480, a, "right");
  assert.ok(Math.abs(r.x - (500 + 240 * Math.cos(a))) < 1e-9);
  assert.ok(r.y < 400); // a counter-clockwise tilt lifts the right edge
  const l = edgePoint(500, 400, 480, 0, "left");
  assert.deepStrictEqual(l, { x: 260, y: 400 });
});

test("a faded end is labelled: which way, and the search's words or the row's number", async () => {
  const { offLabel } = await import("../../client/src/thread.ts");
  assert.strictEqual(offLabel("query", false, "Nick Drake"), "↓ “Nick Drake”");
  assert.strictEqual(offLabel("query", true, "Iron and Wine Naked as We Came"), "↑ “Iron and Wine Nak…”");
  assert.strictEqual(offLabel("row", true, "04"), "↑ 04");
});
