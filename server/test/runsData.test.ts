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

test("the result column leads with words, never a raw code (Stage 3, item 16)", async () => {
  const { resultWordsOf } = await import("../../client/src/runsData.ts");
  const busy = resultWordsOf(run({ status: "failed", code: "curator-busy" }));
  assert.equal(busy.text, "Anthropic rate-limiting");
  // the title is the cause sentence, with no code in it any more
  assert.equal(busy.title, "Anthropic was rate-limiting or overloaded.");
  for (const code of ["seed-unreadable", "spotify-auth", "something-new", undefined]) {
    const w = resultWordsOf(run({ status: "failed", code }));
    assert.doesNotMatch(w.text + w.title, /undefined|NaN|Infinity/);
    assert.ok(!/[a-z]+-[a-z]+/.test(w.text + w.title), `a code leaked: ${w.text} / ${w.title}`);
  }
  assert.equal(resultWordsOf(run({ status: "failed", code: "something-new" })).text, "Unlisted cause");
  assert.equal(resultWordsOf(run({ status: "failed" })).text, "Other error");
  assert.equal(resultWordsOf(run({ status: "interrupted" })).text, "Server restarted");
  // non-failures read as they did
  assert.equal(resultWordsOf(run({ verified: 8, checked: 8 })).text, "8/8 ✓");
  assert.equal(resultWordsOf(run({ status: "stopped" })).text, "visitor left");
});

test("every code the page can be handed has words and a cause, and none echoes itself (item 16)", async () => {
  const { wordsOfCode, causeOf, rowSummary, phaseWordsOf, outcomeWordsOf } = await import("../../client/src/runsData.ts");
  const codes = [
    "quota", "curator-offline", "curator-busy", "deadline", "no-card", "seed-unreadable", "spotify-auth", "failed",
    "interrupted", "invalid", "locked", "cross-site", "cap-mixtape", "cap-refine", "cap-replace", "cap-account",
    "cap-network", "cap-everyone", "cap-save",
  ];
  const words = new Set<string>();
  for (const code of codes) {
    const w = wordsOfCode(code);
    assert.notEqual(w, "Unlisted cause", `${code} has no words`);
    assert.ok(!w.includes(code) || !code.includes("-"), `${code} echoes itself: ${w}`);
    assert.doesNotMatch(w, /undefined|NaN|Infinity/);
    assert.match(causeOf(code), /^[A-Z“].*\.$/, `${code} has no cause sentence`);
    if (code !== "failed") assert.notEqual(causeOf(code), causeOf("failed"), `${code} falls through to the generic cause`);
    words.add(w);
  }
  assert.equal(words.size, codes.length, "two codes share the same words");
  // unknown and missing codes are still words
  assert.equal(wordsOfCode("brand-new-code"), "Unlisted cause");
  assert.equal(wordsOfCode(undefined), "Other error");
  assert.equal(causeOf("brand-new-code"), causeOf("failed"));
  assert.equal(causeOf("toString"), causeOf("failed"));
  assert.equal(wordsOfCode("toString"), "Unlisted cause");
  // the screen reader's row line says the cause in words
  const line = rowSummary(run({ status: "failed", code: "cap-mixtape" as never, durationMs: 3000 }), T);
  assert.match(line, /failed: Guest's new-mixtape cap/);
  assert.doesNotMatch(line, /cap-mixtape|undefined|NaN/);
  assert.equal(phaseWordsOf("curate"), "the curator's rounds");
  assert.equal(phaseWordsOf("seed"), "reading the seed playlist");
  assert.equal(phaseWordsOf(undefined), null);
  assert.equal(phaseWordsOf("other"), null);
  assert.equal(outcomeWordsOf("repeat-cap"), "Repeat limit");
  assert.equal(outcomeWordsOf("something-new"), "Other answer");
});

test("each thinking round gets one mark for one meaning (Stage 3, item 14)", async () => {
  const { callMarkOf, searchMarkOf } = await import("../../client/src/runsData.ts");
  assert.equal(callMarkOf({ ms: 3000 }, "done"), "done");
  assert.equal(callMarkOf({ ms: 3000, failed: true }, "failed"), "error");
  // threw without ever answering: still "errored", not "no answer"
  assert.equal(callMarkOf({ failed: true }, "failed"), "error");
  assert.equal(callMarkOf({}, "running"), "live");
  assert.equal(callMarkOf({}, "stopped"), "cut");
  // never answered before the run failed: the timeout, told apart from a throw
  assert.equal(callMarkOf({}, "failed"), "noanswer");
  assert.equal(callMarkOf({}, "interrupted"), "noanswer");
  assert.equal(searchMarkOf({ cached: false, outcome: "results" }), "search");
  assert.equal(searchMarkOf({ cached: true, outcome: "results" }), "cached");
  assert.equal(searchMarkOf({ cached: false, outcome: "repeat-cap" }), "refused");
  assert.equal(searchMarkOf({ cached: false }), "search");
});

test("the key lists exactly the marks the rows on screen carry (item 14)", async () => {
  const { legendOf, LEGEND } = await import("../../client/src/runsData.ts");
  const card = run({
    calls: [{ n: 1, at: 0, ms: 4000 }],
    searches: [{ id: 1, query: "q", at: 4000, ms: 300, cached: false, outcome: "results" } as never],
    checkAt: 20_000,
    checkMs: 200,
  });
  assert.deepEqual(legendOf([card], T), ["call-done", "search", "check"]);
  const threw = run({ status: "failed", code: "curator-busy", calls: [{ n: 1, at: 0, ms: 3000, failed: true }], durationMs: 3100 });
  const timedOut = run({ status: "failed", code: "deadline", calls: [{ n: 1, at: 0, ms: 2000 }, { n: 2, at: 2000 }], durationMs: 360_000 });
  assert.deepEqual(legendOf([threw], T), ["call-error"]);
  assert.deepEqual(legendOf([timedOut, card], T), ["call-done", "call-noanswer", "search", "check", "over"]);
  assert.deepEqual(legendOf([], T), []);
  // every key has words
  for (const k of Object.keys(LEGEND) as (keyof typeof LEGEND)[]) assert.ok(LEGEND[k].label && LEGEND[k].title);
});

test("a run past the axis ends in a break, not a sliver pile or a silent clip (Stage 3, item 15)", async () => {
  const { rowMarks } = await import("../../client/src/runsData.ts");
  const long = run({
    status: "failed",
    code: "deadline",
    durationMs: 360_000,
    calls: [{ n: 1, at: 0, ms: 5000 }, { n: 2, at: 5000 }, { n: 3, at: 200_000, ms: 1000 }],
    searches: [{ id: 1, query: "q", at: 90_000, ms: 300, cached: false, outcome: "results" } as never],
  });
  const m = rowMarks(long, T);
  assert.equal(m.over, true);
  // the round that started past 60 s and the search at 90 s are left out
  assert.deepEqual(m.calls.map((c) => c.n), [1, 2]);
  assert.equal(m.searches.length, 0);
  // the open round stops at the edge, where the break is drawn
  assert.equal(m.calls[1]!.x1, 1);
  assert.equal(m.calls[1]!.mark, "noanswer");
  // no ✕ drawn at the clamped edge; the break and Took carry the end
  assert.equal(m.end, null);
  const short = rowMarks(run({ status: "failed", code: "quota", durationMs: 6000, calls: [{ n: 1, at: 0, ms: 5000 }] }), T);
  assert.equal(short.over, false);
  assert.deepEqual(short.end, { x: 0.1, glyph: "failed" });
  for (const c of [...m.calls, ...short.calls]) {
    assert.ok(Number.isFinite(c.x0) && Number.isFinite(c.x1) && c.x0 <= c.x1 && c.x1 <= 1);
  }
});

test("a running row is drawn to now; a done row's title says it is full (items 14, 16)", async () => {
  const { rowMarks, glossOf } = await import("../../client/src/runsData.ts");
  const live = run({
    status: "running",
    startedAt: T - 12_000,
    durationMs: undefined as never,
    lastAt: 11_000,
    calls: [{ n: 1, at: 0, ms: 5000 }, { n: 2, at: 6000 }],
  });
  const m = rowMarks(live, T);
  assert.equal(m.calls[1]!.mark, "live");
  assert.equal(m.now, 0.2);
  assert.equal(m.calls[1]!.x1, 0.2);
  assert.equal(m.end, null);
  assert.equal(m.over, false);
  assert.equal(glossOf("8/8 ✓"), "A card where Spotify found every song");
  assert.equal(glossOf("5/8 ◐"), "A card where Spotify found only some of the songs");
  assert.equal(glossOf("visitor left"), undefined);
});

test("the cost tile's dots are the kept runs' own estimates, never NaN (item 16)", async () => {
  const { costPoints } = await import("../../client/src/runsData.ts");
  const price = { inputPerMTok: 2, outputPerMTok: 10 };
  const runs = [
    run({ startedAt: T - 3000, tokensIn: 10_000, tokensOut: 1000 }), // $0.03
    run({ startedAt: T - 5000, tokensIn: 20_000, tokensOut: 2000 }), // $0.06
    run({ startedAt: T - 4000, kind: "refine", tokensIn: 5000, tokensOut: 500 }), // $0.015
    run({ startedAt: T - 2000 }), // no token count
    run({ startedAt: T - 999_999, tokensIn: 10_000, tokensOut: 1000 }), // before the window
  ];
  const all = costPoints(runs, T - 10_000, "all", price);
  assert.deepEqual(all.costs.map((c) => Math.round(c * 1000)), [60, 15, 30]); // oldest first
  assert.equal(Math.round(all.max * 1000), 60);
  assert.equal(Math.round(all.median! * 1000), 30);
  assert.deepEqual(costPoints(runs, T - 10_000, "refine", price).costs.length, 1);
  // no price, nothing kept, or all zero: no dots, and max never 0
  for (const c of [costPoints(runs, T - 10_000, "all", null), costPoints([], 0, "all", price)]) {
    assert.deepEqual(c.costs, []);
    assert.equal(c.median, null);
    assert.ok(c.max > 0);
  }
  const zero = costPoints([run({ tokensIn: 0, tokensOut: 0 })], 0, "all", price);
  assert.deepEqual(zero.costs, [0]);
  assert.ok(zero.max > 0 && Number.isFinite(0 / zero.max));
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
