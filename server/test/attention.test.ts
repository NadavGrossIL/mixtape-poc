// The runs page's "Should I act?" verdict (client/src/runsData.ts attention):
// what raises an item, what never does, the order, and that the count in a
// line is exactly the runs its "Show these" control filters to.

import test from "node:test";
import assert from "node:assert";
import { attention, attentionLine, clock, quietLine, waterfallRows } from "../../client/src/runsData.ts";
import type { BookRun } from "../../client/src/types.ts";

const T = Date.UTC(2026, 10, 29, 12, 0, 0);
let seq = 0;
function run(over: Partial<BookRun>): BookRun {
  return {
    id: `r${seq++}`,
    kind: "new",
    startedAt: T - 600_000,
    status: "done",
    lastAt: 0,
    prompt: "",
    calls: [],
    searches: [],
    searchCount: 0,
    written: 8,
    checked: 8,
    verified: 8,
    durationMs: 24_000,
    ...over,
  };
}
const opts = { window: "hour" as const, kind: "all" as const, now: T, slowestCardMs: 40_000, live: true };
const min = (m: number) => T - m * 60_000;

test("a lone failure, a visitor's stop and a seed link are quiet", () => {
  const runs = [
    run({ startedAt: min(30), status: "failed", code: "curator-busy" }),
    run({ startedAt: min(20), status: "stopped" }),
    run({ startedAt: min(15), status: "failed", code: "seed-unreadable" }),
    run({ startedAt: min(10), status: "interrupted" }),
    run({ startedAt: min(5) }), // the latest finished run is a card
  ];
  const a = attention(runs, opts);
  assert.equal(a.kind, "quiet");
  assert.equal(quietLine(a as Extract<typeof a, { kind: "quiet" }>), `Nothing needs you. Last failure ${clock(min(30))} (Anthropic rate-limiting).`);
  const none = attention([run({})], opts);
  assert.equal(quietLine(none as Extract<typeof none, { kind: "quiet" }>), "Nothing needs you. No failures on our side in this window.");
});

test("two of a cause, or the latest finished run failing, raise it; the count is the filter's", () => {
  const runs = [
    run({ id: "b1", startedAt: min(40), status: "failed", code: "curator-busy" }),
    run({ id: "b2", startedAt: min(30), status: "failed", code: "curator-busy" }),
    run({ startedAt: min(20) }),
    run({ id: "nc", startedAt: min(10), status: "failed", code: "no-card", durationMs: 50_000 }),
  ];
  const a = attention(runs, opts);
  assert.equal(a.kind, "act");
  if (a.kind !== "act") return;
  assert.deepEqual(a.items.map((i) => i.key), ["curator-busy", "no-card"]);
  assert.deepEqual(a.items[0]!.ids, ["b2", "b1"]);
  assert.equal(attentionLine(a.items[0]!), `Anthropic rate-limiting · 2 runs · last at ${clock(min(30))}`);
  const shown = waterfallRows(runs, { window: "hour", kind: "all", status: "failed", sort: "newest", now: T, only: new Set(a.items[0]!.ids) });
  assert.deepEqual(shown.rows.map((r) => r.id), ["b2", "b1"]);
});

test("quota and the 6-minute limit raise even once, quota first, and quota's advice is only said while true", () => {
  const runs = [
    run({ startedAt: min(50), status: "failed", code: "deadline", durationMs: 360_000 }),
    run({ startedAt: min(40), status: "failed", code: "quota" }),
  ];
  const a = attention(runs, opts);
  assert.equal(a.kind, "act");
  if (a.kind !== "act") return;
  assert.deepEqual(a.items.map((i) => i.key), ["quota", "deadline"]);
  assert.match(a.items[0]!.note!, /nothing to do but wait/);
  const after = attention([...runs, run({ startedAt: min(5) })], opts);
  assert.equal(after.kind === "act" && after.items[0]!.note, "Cards have come back since.");
});

test("a run going longer than the slowest card is raised, never on a stale page, and never more than three items", () => {
  const long = run({ id: "h", startedAt: T - 90_000, status: "running", durationMs: undefined, lastAt: 80_000 });
  const a = attention([long, run({})], opts);
  assert.equal(a.kind === "act" && a.items[0]!.key, "hung");
  assert.equal(attention([long, run({})], { ...opts, live: false }).kind, "quiet");
  assert.equal(attention([long, run({})], { ...opts, slowestCardMs: null }).kind, "quiet");
  const many = ["quota", "deadline", "curator-offline", "no-card"].map((code, i) => run({ startedAt: min(50 - i), status: "failed", code }));
  const m = attention(many, opts);
  assert.equal(m.kind === "act" && m.items.length, 3);
  // outside the window or the kind: not counted
  assert.equal(attention([run({ startedAt: min(90), status: "failed", code: "quota" })], opts).kind, "quiet");
  assert.equal(attention([run({ startedAt: min(9), status: "failed", code: "quota" })], { ...opts, kind: "refine" }).kind, "quiet");
});
