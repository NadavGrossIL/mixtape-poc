// The runs page's pure half (client/src/runsData.ts): the numbers it prints
// are formatted honestly, the shared axis clips instead of rescaling, the
// filters count what they show, and two searches at once are drawn apart.

import test from "node:test";
import assert from "node:assert";
import {
  fmtSec,
  fmtMs,
  fmtPct,
  fmtUsd,
  xOf,
  niceTicks,
  searchSlots,
  waterfallRows,
  resultOf,
  partsOf,
  percentile,
  runCost,
  elapsedOf,
  AXIS_MS,
} from "../../client/src/runsData.ts";
import type { BookRun } from "../../client/src/types.ts";

const T = Date.UTC(2026, 10, 29, 12, 0, 0);
function run(over: Partial<BookRun>): BookRun {
  return {
    id: "x",
    kind: "new",
    startedAt: T - 60_000,
    status: "done",
    lastAt: 0,
    prompt: "",
    calls: [],
    searches: [],
    searchCount: 0,
    written: 8,
    checked: 8,
    verified: 7,
    durationMs: 24_000,
    ...over,
  };
}

test("formatting says what it means and dashes what it doesn't know", () => {
  assert.equal(fmtSec(24_715), "24.7 s");
  assert.equal(fmtSec(67_000), "1m 07s");
  assert.equal(fmtSec(360_000), "6m 00s");
  assert.equal(fmtSec(null), "—");
  assert.equal(fmtMs(180), "180 ms");
  assert.equal(fmtPct(0.8604), "86%");
  assert.equal(fmtUsd(0.0454), "$0.045");
  assert.equal(fmtUsd(1.695), "$1.70");
});

test("the waterfall axis is fixed and clips; a chart's own axis rounds up", () => {
  assert.equal(xOf(30_000), 0.5);
  assert.equal(xOf(360_000), 1);
  assert.equal(xOf(-5), 0);
  assert.equal(AXIS_MS, 60_000);
  assert.deepEqual(niceTicks(23_400), { domain: 25_000, ticks: [0, 5000, 10_000, 15_000, 20_000, 25_000] });
  assert.equal(niceTicks(67_000).domain, 80_000);
});

test("two searches at once go on two slots", () => {
  const slots = searchSlots([
    { id: 1, query: "a", at: 100, ms: 400 },
    { id: 2, query: "b", at: 100, ms: 300 },
    { id: 3, query: "c", at: 100, ms: 200 },
  ]);
  assert.deepEqual(
    slots.map((x) => [x.s.id, x.slot]),
    [
      [1, 0],
      [2, 1],
      [3, 1],
    ]
  );
});

test("filters count every status in the window and keep the newest 40", () => {
  const runs = [
    ...Array.from({ length: 45 }, (_, i) => run({ id: `d${i}`, startedAt: T - (i + 1) * 60_000 })),
    run({ id: "f", status: "interrupted", startedAt: T - 10_000 }),
    run({ id: "old", startedAt: T - 3 * 3_600_000 }),
  ];
  const all = waterfallRows(runs, { window: "hour", kind: "all", status: "all", sort: "newest", now: T });
  assert.equal(all.counts.all, 46);
  assert.equal(all.counts.failed, 1); // interrupted reads as failed
  assert.equal(all.rows.length, 40);
  assert.equal(all.rows[0]!.id, "f");
  const failed = waterfallRows(runs, { window: "hour", kind: "all", status: "failed", sort: "newest", now: T });
  assert.deepEqual(failed.rows.map((r) => r.id), ["f"]);
  const slow = waterfallRows(
    [run({ id: "a", durationMs: 10_000 }), run({ id: "b", durationMs: 70_000 })],
    { window: "all", kind: "all", status: "all", sort: "slowest", now: T }
  );
  assert.deepEqual(slow.rows.map((r) => r.id), ["b", "a"]);
});

test("a running run grows with the clock and says what it is doing", () => {
  const r = run({ status: "running", durationMs: undefined, startedAt: T - 9000, calls: [{ n: 1, at: 10, ms: 4500 }, { n: 2, at: 5000 }] });
  assert.equal(elapsedOf(r, T), 9000);
  assert.equal(resultOf(r), "round 2");
  assert.equal(partsOf(r, T).modelMs, 4500 + 4000);
});

test("partsOf counts overlapping searches once while a run is in flight", () => {
  const r = run({
    status: "running",
    durationMs: undefined,
    searches: [
      { id: 1, query: "", at: 0, ms: 400 },
      { id: 2, query: "", at: 0, ms: 300 },
      { id: 3, query: "", at: 1000, ms: 100 },
    ],
  });
  assert.equal(partsOf(r, T).searchMs, 500);
});

test("results and costs", () => {
  assert.equal(resultOf(run({})), "7/8 ◐"); // partial: not the same ✓ as a full card
  assert.equal(resultOf(run({ verified: 8, checked: 8 })), "8/8 ✓");
  assert.equal(resultOf(run({ kind: "refine", checked: 2, verified: 2 })), "2/2 new ✓");
  assert.equal(resultOf(run({ status: "failed", code: "quota" })), "quota");
  assert.equal(resultOf(run({ status: "stopped" })), "visitor left");
  assert.equal(runCost(run({ tokensIn: 10_000, tokensOut: 1000 }), { inputPerMTok: 2, outputPerMTok: 10 }), 0.03);
  assert.equal(runCost(run({}), { inputPerMTok: 2, outputPerMTok: 10 }), null);
  assert.equal(percentile([1, 2, 3, 4], 0.5), 2.5);
});

test("a partial card is told apart from a full one (panel round 4)", async () => {
  const { isPartial } = await import("../../client/src/runsData.ts");
  assert.equal(isPartial({ status: "done", verified: 5, checked: 8 }), true);
  assert.equal(isPartial({ status: "done", verified: 8, checked: 8 }), false);
  assert.equal(isPartial({ status: "failed", verified: 5, checked: 8 }), false);
});

test("the result column leads with words, never a raw code alone (edit pass)", async () => {
  const { resultWordsOf } = await import("../../client/src/runsData.ts");
  const busy = resultWordsOf(run({ status: "failed", code: "curator-busy" }));
  assert.equal(busy.text, "Anthropic rate-limiting");
  assert.match(busy.title, /rate-limiting \(curator-busy\)$/);
  // codes glossOf doesn't know still get words, and nothing reads "undefined"
  for (const code of ["seed-unreadable", "spotify-auth", "something-new", undefined]) {
    const w = resultWordsOf(run({ status: "failed", code }));
    assert.doesNotMatch(w.text + w.title, /undefined|NaN|Infinity/);
    assert.ok(!/^[a-z-]+$/.test(w.text) || w.text === "failed", w.text);
  }
  assert.equal(resultWordsOf(run({ status: "failed", code: "something-new" })).text, "Failed");
  assert.equal(resultWordsOf(run({ status: "interrupted" })).text, "Server restarted");
  // non-failures read as they did
  assert.equal(resultWordsOf(run({ verified: 8, checked: 8 })).text, "8/8 ✓");
  assert.equal(resultWordsOf(run({ status: "stopped" })).text, "visitor left");
});

test("the headline success rate counts full cards from the kept runs alone (edit pass)", async () => {
  const { fullCardRate } = await import("../../client/src/runsData.ts");
  const runs = [
    run({ verified: 8, checked: 8 }), // full
    run({ verified: 5, checked: 8 }), // partial: a card, not a full one
    run({ status: "failed", code: "quota" }),
    run({ status: "stopped" }), // not counted
    run({ status: "running" }), // not counted
    run({ verified: 8, checked: 8, kind: "refine" }),
    run({ verified: 8, checked: 8, startedAt: T - 10 * 86_400_000 }), // before the window
  ];
  assert.deepEqual(fullCardRate(runs, T - 3_600_000, "all"), { rate: 2 / 4, n: 4 });
  assert.deepEqual(fullCardRate(runs, T - 3_600_000, "refine"), { rate: 1, n: 1 });
  assert.deepEqual(fullCardRate([], 0, "all"), { rate: null, n: 0 });
});
