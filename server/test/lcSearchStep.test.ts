// One search on the LangChain curator must follow the app's quota rules: a
// cached search is free, a live one is charged to BOTH budgets or to neither,
// no more than N leave at once, and a spent daily quota stops the run.

import test from "node:test";
import assert from "node:assert";
import { makeLimiter, makeSearchStep } from "../lc/searchStep.ts";
import { makeSearchBudget } from "../searchBudget.ts";

function setup({ cached = [] as string[], loop = 20, request = 30, maxCached = undefined as number | undefined, search = async (q: string) => [{ ref: q }], now = undefined as (() => number) | undefined } = {}) {
  const calls: string[] = [];
  const fatal: unknown[] = [];
  const budgets = { loop: makeSearchBudget(loop), request: makeSearchBudget(request) };
  const step = makeSearchStep({
    isCached: (q) => cached.includes(q),
    search: async (q) => {
      calls.push(q);
      return search(q);
    },
    ...budgets,
    concurrency: 2,
    onFatal: (err) => fatal.push(err),
    signal: new AbortController().signal, // a run that is never ended
    maxCached,
    now,
  });
  return { step, calls, fatal, ...budgets };
}

test("a live search is charged to both budgets and comes back fenced", async () => {
  const s = setup();
  const out = await s.step("nick drake");
  assert.match(out, /<catalog_results>/);
  assert.match(out, /nick drake/);
  assert.equal(s.loop.spent(), 1);
  assert.equal(s.request.spent(), 1);
});

test("a cached search is free — and still answered when both budgets are empty", async () => {
  const s = setup({ cached: ["seen before"], loop: 0, request: 0 });
  const out = await s.step("seen before");
  assert.match(out, /<catalog_results>/);
  assert.equal(s.loop.spent(), 0);
  assert.equal(s.request.spent(), 0);
});

test("the run's own cap refuses the next live search and charges nothing", async () => {
  const s = setup({ loop: 2 });
  await s.step("a");
  await s.step("b");
  const out = await s.step("c");
  assert.match(out, /Search budget for this mixtape is used up \(2 searches\)/);
  assert.doesNotMatch(out, /own knowledge/, "a refusal must never invite made-up tracks");
  assert.deepEqual(s.calls, ["a", "b"], "the refused search never reached Spotify");
  assert.equal(s.request.spent(), 2);
});

test("the request-wide allowance refuses too, without charging the run's cap", async () => {
  const s = setup({ request: 1 });
  await s.step("a");
  const out = await s.step("b");
  assert.match(out, /used up/);
  assert.equal(s.loop.spent(), 1, "a refused search must not leak the run's cap");
  assert.deepEqual(s.calls, ["a"]);
});

test("a passing Spotify failure is told to the model; the run goes on", async () => {
  const s = setup({
    search: async () => {
      throw new Error("Spotify API 502");
    },
  });
  const out = await s.step("a");
  assert.match(out, /unavailable right now/);
  assert.equal(s.fatal.length, 0);
});

test("a spent daily quota and a refused login are fatal: reported and thrown", async () => {
  for (const [err, outcome] of [
    [Object.assign(new Error("daily quota"), { quotaExceeded: true }), "quota"],
    [Object.assign(new Error("Spotify API 401"), { status: 401 }), "failed"],
  ] as const) {
    const seen: string[] = [];
    const s = setup({ search: async () => Promise.reject(err) });
    await assert.rejects(s.step("a", (o) => void seen.push(o.outcome)), (thrown) => thrown === err);
    assert.deepEqual(s.fatal, [err]);
    assert.deepEqual(seen, [outcome]);
  }
});

test("no more than two searches are out at once, and all of them finish", async () => {
  let out = 0;
  let peak = 0;
  const s = setup({
    search: async (q) => {
      peak = Math.max(peak, ++out);
      await new Promise((r) => setTimeout(r, 5));
      out--;
      return [{ ref: q }];
    },
  });
  await Promise.all(["a", "b", "c", "d", "e", "f", "g", "h", "i"].map((q) => s.step(q)));
  assert.equal(peak, 2);
  assert.equal(s.calls.length, 9);
});

test("makeLimiter: a failed job frees its place", async () => {
  const limit = makeLimiter(1);
  await assert.rejects(limit(async () => Promise.reject(new Error("boom"))), /boom/);
  assert.equal(await limit(async () => "next"), "next");
});

test("cached searches are capped per run, so a prompt can't loop the model on free repeats", async () => {
  const s = setup({ cached: ["again"], maxCached: 3 });
  for (let i = 0; i < 3; i++) assert.match(await s.step("again"), /<catalog_results>/);
  const out = await s.step("again");
  assert.doesNotMatch(out, /<catalog_results>/, "the 4th repeat gets no results fed back");
  assert.match(out, /Commit now/);
  assert.doesNotMatch(out, /own knowledge/, "a refusal must never invite made-up tracks");
  assert.equal(s.loop.spent(), 0, "the cap on repeats never touches the Spotify budgets");
  // a live search still goes through
  assert.match(await s.step("fresh"), /<catalog_results>/);
});

// ── observation (the browser's trace of a run) ──

test("an observer is told which path each search took", async () => {
  const quota = Object.assign(new Error("quota"), { quotaExceeded: true });
  const seen: unknown[] = [];
  const watch = (o: unknown) => void seen.push(o);
  const fresh = setup({ cached: ["old"], loop: 2, maxCached: 1 });
  await fresh.step("old", watch); // cached, answered
  await fresh.step("old", watch); // cached, over the repeat cap
  await fresh.step("new", watch); // live, answered
  await fresh.step("newer", watch); // live, answered
  await fresh.step("newest", watch); // live, over the run's cap
  const broken = setup({ search: async () => Promise.reject(new Error("502")) });
  await broken.step("x", watch);
  const gone = setup({ search: async () => Promise.reject(quota) });
  await assert.rejects(gone.step("y", watch));
  assert.deepEqual(seen, [
    { outcome: "results", cached: true, found: [{ ref: "old" }] },
    { outcome: "repeat-cap", cached: true },
    { outcome: "results", cached: false, found: [{ ref: "new" }] },
    { outcome: "results", cached: false, found: [{ ref: "newer" }] },
    { outcome: "budget", cached: false },
    { outcome: "failed", cached: false },
    { outcome: "quota", cached: false },
  ]);
});

test("observing a search changes nothing the model gets back — even an observer that throws", async () => {
  const paths = (s: ReturnType<typeof setup>, observe?: (o: unknown, timing: unknown) => void) =>
    Promise.all(["a", "b", "c", "a"].map((q) => s.step(q, observe)));
  // the watched runs also move the clock the timing is read from
  let t = 0;
  const ticking = () => (t += 37);
  const timings: unknown[] = [];
  const plain = await paths(setup({ cached: ["a"], loop: 1, maxCached: 1 }));
  const watched = await paths(setup({ cached: ["a"], loop: 1, maxCached: 1, now: ticking }), (_o, timing) => void timings.push(timing));
  const throwing = await paths(setup({ cached: ["a"], loop: 1, maxCached: 1, now: ticking }), () => {
    throw new Error("a broken watcher");
  });
  assert.deepEqual(watched, plain);
  assert.deepEqual(throwing, plain);
  assert.equal(timings.length, 4, "not vacuous: every path was timed");
  const failing = (observe?: (o: unknown, timing: unknown) => void) =>
    setup({ search: async () => Promise.reject(new Error("502")), now: ticking }).step("x", observe);
  assert.equal(await failing(() => { throw new Error("no"); }), await failing());
});

test("the observer is told the wait for a slot and the call apart", async () => {
  let t = 0;
  const timings: { q: string; timing: unknown }[] = [];
  const gates: (() => void)[] = [];
  const step = makeSearchStep({
    isCached: () => false,
    // each search answers when the test opens its gate, 100 ms of clock later
    search: (q) => new Promise((go) => gates.push(() => ((t += 100), go([{ ref: q }])))),
    loop: makeSearchBudget(2),
    request: makeSearchBudget(30),
    concurrency: 1,
    onFatal: () => {},
    signal: new AbortController().signal,
    now: () => t,
  });
  const watch = (q: string) => (_o: unknown, timing: unknown) => void timings.push({ q, timing });
  const a = step("a", watch("a"));
  const b = step("b", watch("b")); // waits for a's slot
  const c = step("c", watch("c")); // waits, then over the run's cap: no call
  await new Promise((r) => setImmediate(r));
  gates.shift()!();
  await a;
  await new Promise((r) => setImmediate(r));
  gates.shift()!();
  await Promise.all([b, c]);
  assert.deepEqual(timings, [
    { q: "a", timing: { waitMs: 0, callMs: 100 } },
    { q: "b", timing: { waitMs: 100, callMs: 100 } },
    { q: "c", timing: { waitMs: 200 } },
  ]);
});

// ── an ended run starts nothing more ──

test("once the run is aborted, a queued search never starts, spends or is observed — and still settles", async () => {
  const run = new AbortController();
  const loop = makeSearchBudget(20);
  const request = makeSearchBudget(30);
  const started: string[] = [];
  const gates: (() => void)[] = [];
  const seen: string[] = [];
  const step = makeSearchStep({
    // "e" is cached: a cache read is not a search worth making for a dead run either
    isCached: (q) => q === "e",
    search: (q) => {
      started.push(q);
      return new Promise((go) => gates.push(() => go([{ ref: q }])));
    },
    loop,
    request,
    concurrency: 2,
    onFatal: () => {},
    signal: run.signal,
  });
  const all = Promise.allSettled(["a", "b", "c", "d", "e"].map((q) => step(q, () => void seen.push(q))));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(started, ["a", "b"], "two are out, three wait");
  const why = new Error("the visitor left");
  run.abort(why);
  // each search that starts opens a gate; open them until none is left
  while (gates.length) {
    gates.shift()!();
    await new Promise((r) => setImmediate(r));
  }
  const ends = await all;
  assert.deepEqual(started, ["a", "b"], "nothing queued started after the abort");
  assert.equal(loop.spent(), 2);
  assert.equal(request.spent(), 2);
  assert.deepEqual(seen, ["a", "b"], "the two in flight finished; the queued ones told nobody");
  assert.deepEqual(ends.map((e) => e.status), ["fulfilled", "fulfilled", "rejected", "rejected", "rejected"]);
  for (const e of ends.slice(2)) assert.equal((e as PromiseRejectedResult).reason, why);
});
