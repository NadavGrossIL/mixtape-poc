// The runs book (/runs): a run's record follows its stream events, its wall
// clock splits into parts that add up, the numbers on the tiles are the
// arithmetic they claim, the file stays bounded and private, and nothing it
// does can throw into a run.

import test from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  makeRunsBook,
  summarize,
  percentile,
  unionMs,
  splitOf,
  parseRunSummary,
  inRun,
  tapTokens,
  windowStart,
  MAX_RUNS,
  MAX_PROMPT_CHARS,
  type RunRecord,
} from "../runsBook.ts";
import { runSummary } from "../lc/runLog.ts";

const dirs: string[] = [];
test.after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function fresh(start = Date.UTC(2026, 10, 29, 12, 0, 0)) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mixtape-runs-"));
  dirs.push(dir);
  let t = start;
  let n = 0;
  const clock = {
    now: () => t,
    advance(ms: number) {
      t += ms;
    },
  };
  const make = () => makeRunsBook({ dir, now: clock.now, id: () => `r${++n}` });
  return { dir, file: path.join(dir, ".runs.json"), clock, book: make(), reopen: make };
}

// A typical new mixtape, event by event, as /api/generate/stream sends them.
function playNewRun(o: ReturnType<ReturnType<typeof makeRunsBook>["start"]>) {
  o.event("curating", { prompt: "x" });
  o.event("round", { n: 1, at: 10 });
  o.event("rounded", { n: 1, at: 4510, ms: 4500, searches: 2 });
  o.event("search", { id: 1, query: "nick drake pink moon", at: 4520 });
  o.event("search", { id: 2, query: "bill evans peace piece", at: 4520 });
  o.event("searched", { id: 1, outcome: "results", cached: false, count: 10, ms: 400, at: 4920, waitMs: 0, callMs: 400 });
  o.event("searched", { id: 2, outcome: "results", cached: true, count: 10, ms: 1, at: 4521, waitMs: 0, callMs: 1 });
  o.event("round", { n: 2, at: 4930 });
  o.event("rounded", { n: 2, at: 12930, ms: 8000, committed: true });
  for (let i = 0; i < 8; i++) o.event("track", { index: i, artist: "a", title: "t" });
  o.event("curated", { count: 8, rounds: 2 });
  for (let i = 0; i < 8; i++) {
    o.event("resolving", { index: i });
    o.event("resolved", { index: i, resolved: i !== 3 });
  }
  o.event("done", {
    verified: 7,
    trace: {
      totalMs: 13200,
      searchCount: 2,
      phases: [
        { phase: "curate", at: 0, ms: 12950 },
        { phase: "check", at: 12950, ms: 250 },
      ],
      calls: [
        { n: 1, at: 10, ms: 4500, searches: 2 },
        { n: 2, at: 4930, ms: 8000, committed: true },
      ],
    },
  });
}

test("percentile interpolates and says null for no data", () => {
  assert.equal(percentile([], 0.5), null);
  assert.equal(percentile([5], 0.95), 5);
  assert.equal(percentile([1, 2, 3, 4], 0.5), 2.5);
  assert.equal(percentile([10, 20, 30, 40, 50], 0.95), 48);
});

test("unionMs counts overlapping searches once", () => {
  assert.equal(unionMs([]), 0);
  assert.equal(unionMs([[0, 100], [50, 150], [300, 400]]), 250);
  assert.equal(unionMs([[0, 100], [10, 20]]), 100);
});

test("a finished run follows its events, and its split adds up to its wall clock", () => {
  const { book } = fresh();
  const o = book.start("new", "sunday morning, slow coffee");
  playNewRun(o);
  o.closed(); // the close after `done` must not turn it into "stopped"
  const r = book.snapshot().recent[0]!;
  assert.equal(r.status, "done");
  assert.equal(r.durationMs, 13200);
  assert.equal(r.calls.length, 2);
  assert.equal(r.searches.length, 2);
  assert.equal(r.searches[1]!.cached, true);
  assert.equal(r.written, 8);
  assert.equal(r.checked, 8);
  assert.equal(r.verified, 7);
  assert.equal(r.checkMs, 250);
  const s = r.split!;
  assert.equal(s.modelMs, 12500);
  assert.equal(s.searchMs, 400); // [4520,4920] ∪ [4520,4521]
  assert.equal(s.modelMs + s.searchMs + s.checkMs + s.otherMs, r.durationMs);
});

test("a stream that closes without done or error is a stopped run; error carries its code", () => {
  const { book, clock } = fresh();
  const a = book.start("new", "a");
  a.event("round", { n: 1, at: 5 });
  clock.advance(3000);
  a.closed();
  const b = book.start("refine", "b");
  b.event("error", { message: "x", code: "curator-busy", phase: "curate" });
  b.event("done", {}); // nothing after the end changes it
  const [rb, ra] = book.snapshot().recent;
  assert.equal(ra!.status, "stopped");
  assert.equal(ra!.durationMs, 3000);
  assert.equal(rb!.status, "failed");
  assert.equal(rb!.code, "curator-busy");
  assert.equal(rb!.phase, "curate");
});

test("a running run is visible while it runs", () => {
  const { book } = fresh();
  const o = book.start("new", "p");
  o.event("round", { n: 1, at: 10 });
  const snap = book.snapshot();
  assert.equal(snap.recent[0]!.status, "running");
  assert.equal(snap.recent[0]!.calls[0]!.ms, undefined);
  assert.equal(snap.summary.all.all.running, 1);
});

test("bounded: the last MAX_RUNS runs, prompts capped", () => {
  const { book } = fresh();
  for (let i = 0; i < MAX_RUNS + 25; i++) book.start("new", "x".repeat(1000)).closed();
  const snap = book.snapshot();
  assert.equal(snap.points.length, MAX_RUNS);
  assert.equal(snap.recent[0]!.prompt.length, MAX_PROMPT_CHARS);
  assert.equal(snap.kept.runs, MAX_RUNS);
});

test("persists 0600; a run still running in the file comes back interrupted", () => {
  const { book, file, reopen } = fresh();
  playNewRun(book.start("new", "kept"));
  book.start("new", "cut").event("round", { n: 1, at: 1200 });
  book.flush();
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const again = reopen().snapshot();
  assert.equal(again.recent.length, 2);
  assert.equal(again.recent[0]!.status, "interrupted");
  assert.equal(again.recent[0]!.code, "interrupted");
  assert.equal(again.recent[0]!.durationMs, 1200);
  assert.equal(again.recent[1]!.status, "done");
});

test("a corrupt file reads as no history", () => {
  const { file, reopen } = fresh();
  fs.writeFileSync(file, "{not json");
  assert.equal(reopen().snapshot().recent.length, 0);
  fs.writeFileSync(file, JSON.stringify({ runs: [{ id: 3 }, { id: "ok", startedAt: 5, status: "weird", calls: [{ n: "x" }] }] }));
  const r = reopen().snapshot().recent;
  assert.equal(r.length, 1);
  assert.equal(r[0]!.status, "interrupted");
  assert.equal(r[0]!.calls.length, 0);
});

test("observation never throws into a run", () => {
  const { book } = fresh();
  const o = book.start("new", "p");
  assert.doesNotThrow(() => {
    o.event("searched", null);
    o.event("round", undefined);
    o.event("done", { trace: { calls: [null, 5], phases: "nope" } });
    o.tokens(null as never);
    o.closed();
  });
});

test("the tiles' arithmetic: success excludes stops, time to card is done runs only", () => {
  const now = Date.UTC(2026, 10, 29, 12, 0, 0);
  const base = { prompt: "", calls: [], searches: [], searchCount: 0, written: 8, checked: 8, verified: 8, lastAt: 0 };
  const runs: RunRecord[] = [
    { ...base, id: "a", kind: "new", startedAt: now - 60_000, status: "done", durationMs: 20_000 },
    { ...base, id: "b", kind: "new", startedAt: now - 50_000, status: "done", durationMs: 30_000 },
    { ...base, id: "c", kind: "refine", startedAt: now - 40_000, status: "failed", code: "quota", durationMs: 5000 },
    { ...base, id: "d", kind: "new", startedAt: now - 30_000, status: "stopped", durationMs: 9000 },
    { ...base, id: "e", kind: "new", startedAt: now - 2 * 3_600_000, status: "interrupted", code: "interrupted", durationMs: 1 },
    { ...base, id: "f", kind: "new", startedAt: now - 1000, status: "running" },
  ];
  const hour = summarize(runs, [], { since: windowStart("hour", now), now, model: "claude-sonnet-5" });
  assert.equal(hour.started, 5);
  assert.equal(hour.successRate, 2 / 3);
  assert.equal(hour.stopRate, 1 / 4);
  assert.equal(hour.timeToCard.n, 2);
  assert.equal(hour.timeToCard.p50, 25_000);
  assert.deepEqual(hour.failures, [{ code: "quota", n: 1, lastAt: now - 40_000 }]);
  const all = summarize(runs, [{ at: now, kind: "new", code: "cap-mixtape" }], { since: 0, now, model: "claude-sonnet-5" });
  assert.equal(all.failed, 2); // interrupted counts as a failure
  assert.deepEqual(all.refusals, [{ code: "cap-mixtape", n: 1 }]);
  const newOnly = summarize(runs, [], { since: 0, now, kind: "refine", model: "claude-sonnet-5" });
  assert.equal(newOnly.started, 1);
  // buckets hold every run in the window
  assert.equal(hour.buckets.reduce((a, b) => a + b.done + b.failed + b.stopped + b.running, 0), 5);
});

test("cost: list price per million, only for runs with tokens, none for an unknown model", () => {
  const { book } = fresh();
  const o = book.start("new", "p");
  o.tokens({ tokensIn: 10_000, tokensOut: 1000 });
  o.tokens({ tokensIn: 5000, tokensOut: 0 }); // a second line adds
  book.start("new", "q");
  const s = book.snapshot().summary.all.all;
  assert.equal(s.cost.n, 1);
  assert.equal(s.cost.p50, (15_000 * 2 + 1000 * 10) / 1e6);
  const other = makeRunsBook({ dir: os.tmpdir(), model: "claude-unknown" });
  assert.equal(other.snapshot().price, null);
});

test("parseRunSummary reads the curator's own log line", () => {
  const line = runSummary({ kind: "generate", outcome: "card", rounds: 3, liveSearches: 7, tokensIn: 12345, tokensOut: 890, ms: 28412 });
  assert.deepEqual(parseRunSummary(line), { tokensIn: 12345, tokensOut: 890 });
  assert.deepEqual(parseRunSummary(line.replace("[curator-lc] ", "")), { tokensIn: 12345, tokensOut: 890 });
  assert.equal(parseRunSummary("[generate/stream] done"), null);
});

test("tokens reach the run that logged them, even with runs interleaved", async () => {
  const { book } = fresh();
  const a = book.start("new", "a");
  const b = book.start("new", "b");
  const tick = () => new Promise((r) => setTimeout(r, 1));
  const log = (tokensIn: number) =>
    tapTokens({
      msg: runSummary({ kind: "generate", outcome: "card", rounds: 1, liveSearches: 0, tokensIn, tokensOut: 1, ms: 1 }),
    });
  await Promise.all([
    inRun(a, async () => {
      await tick();
      await tick();
      log(111);
    }),
    inRun(b, async () => {
      await tick();
      log(222);
    }),
  ]);
  log(999); // outside any run: dropped
  const byId = Object.fromEntries(book.snapshot().recent.map((r) => [r.prompt, r.tokensIn]));
  assert.deepEqual(byId, { a: 111, b: 222 });
});

test("splitOf is undefined until a run ends", () => {
  const r = { calls: [], searches: [], checkMs: 0 } as unknown as RunRecord;
  assert.equal(splitOf(r), undefined);
});
