// The run trace says, for each song, only what is true: a song is joined to a
// search only when the song on the card IS the record that search returned,
// searches keep the order they were asked in, and the payload stays bounded.

import test from "node:test";
import assert from "node:assert";
import { makeRunTrace, refsOf, MAX_TRACED_SEARCHES } from "../runTrace.ts";

// a clock the test moves by hand
function clock(start = 1000) {
  let t = start;
  return { now: () => t, tick: (ms: number) => void (t += ms) };
}
const row = (ref: string) => ({ ref, artist: "A", title: "T", album: "", year: "1970" });
const track = (index: number, ref: string | undefined, uri: string | null, resolved = uri !== null) => ({
  index,
  ref,
  resolved,
  spotifyUri: uri,
});

test("searches are numbered as asked and answered with count, cache and timing", () => {
  const c = clock();
  const trace = makeRunTrace(c.now);
  c.tick(100);
  assert.deepEqual(trace.asked(1, "nils frahm"), { id: 1, query: "nils frahm", at: 100 });
  c.tick(50);
  trace.asked(2, "x".repeat(200));
  c.tick(250);
  // the second finishes first
  assert.deepEqual(trace.answered(2, { outcome: "results", cached: true, found: [row("b")] }), {
    id: 2, outcome: "results", cached: true, count: 1, ms: 250, at: 400,
  });
  c.tick(10);
  assert.deepEqual(trace.answered(1, { outcome: "results", cached: false, found: [row("a"), row("b")] }), {
    id: 1, outcome: "results", cached: false, count: 2, ms: 310, at: 410,
  });
  const report = trace.report([]);
  assert.deepEqual(report.searches.map((s) => s.id), [1, 2]);
  assert.equal(report.searches[1]!.query.length, 80);
  assert.equal(report.searchCount, 2);
});

test("a refused or failed search carries its outcome and no count", () => {
  const trace = makeRunTrace(clock().now);
  trace.asked(1, "q");
  const out = trace.answered(1, { outcome: "budget", cached: false });
  assert.equal(out.outcome, "budget");
  assert.equal("count" in out, false);
});

test("rows that are not catalog rows give no count rather than a made-up 0", () => {
  assert.equal(refsOf({ tracks: { items: [] } }), null);
  assert.deepEqual(refsOf([row("a"), { title: "no ref" }, null]), ["a"]);
  const counted = makeRunTrace(clock().now);
  counted.asked(1, "q");
  // count is what the model was sent: every row, ref or not
  assert.equal(counted.answered(1, { outcome: "results", cached: false, found: [row("a"), { title: "no ref" }] }).count, 2);
  const trace = makeRunTrace(clock().now);
  trace.asked(1, "q");
  assert.equal("count" in trace.answered(1, { outcome: "results", cached: false, found: { odd: true } }), false);
});

test("each song says which searches returned it — only when it IS the quoted record", () => {
  const trace = makeRunTrace(clock().now);
  for (const id of [1, 2, 3]) trace.asked(id, `q${id}`);
  trace.answered(1, { outcome: "results", cached: false, found: [row("a"), row("b")] });
  trace.answered(2, { outcome: "results", cached: false, found: [row("c")] });
  trace.answered(3, { outcome: "results", cached: true, found: [row("a")] });
  assert.deepEqual(
    trace.sources([
      track(0, "a", "spotify:track:a"), // returned by searches 1 and 3
      track(1, "c", "spotify:track:c"), // by search 2
      track(2, "none", "spotify:track:z"), // the curator quoted no search
      track(3, undefined, null), // no ref at all
      track(4, "b", "spotify:track:other"), // resolved to a different record
      track(5, "c", null), // the quoted record did not check out
      track(6, "q", "spotify:track:q"), // the quoted record, from no search in this run
    ]),
    [
      { index: 0, source: "search", from: [1, 3], hits: [{ id: 1, rank: 1, of: 2 }, { id: 3, rank: 1, of: 1 }] },
      { index: 1, source: "search", from: [2], hits: [{ id: 2, rank: 1, of: 1 }] },
      { index: 2, source: "no-ref", from: [] },
      { index: 3, source: "no-ref", from: [] },
      { index: 4, source: "unmatched", from: [] },
      { index: 5, source: "unmatched", from: [] },
      { index: 6, source: "earlier", from: [] },
    ]
  );
});

test("phases run back to back and add up to the total; rounds is the highest heard", () => {
  const c = clock();
  const trace = makeRunTrace(c.now);
  c.tick(5);
  trace.enter("curate");
  trace.round(1);
  trace.round(2);
  c.tick(20_000);
  trace.enter("check");
  c.tick(120);
  const r = trace.report([]);
  assert.deepEqual(r.phases, [
    { phase: "curate", at: 5, ms: 20_000 },
    { phase: "check", at: 20_005, ms: 120 },
  ]);
  assert.equal(r.totalMs, 20_125);
  assert.equal(r.rounds, 2);
  assert.equal(trace.rounds(), 2);
});

test("the listed searches are capped; the count is not", () => {
  const trace = makeRunTrace(clock().now);
  for (let id = 1; id <= MAX_TRACED_SEARCHES + 5; id++) trace.asked(id, "q");
  const r = trace.report([]);
  assert.equal(r.searches.length, MAX_TRACED_SEARCHES);
  assert.equal(r.searchCount, MAX_TRACED_SEARCHES + 5);
});

test("the report never carries a ref", () => {
  const trace = makeRunTrace(clock().now);
  trace.asked(1, "q");
  trace.answered(1, { outcome: "results", cached: false, found: [row("secret-ref-xyz")] });
  const text = JSON.stringify(trace.report([track(0, "secret-ref-xyz", "spotify:track:secret-ref-xyz")]));
  assert.doesNotMatch(text, /secret-ref-xyz/);
});

test("a song's rank is its place among every row the model was sent, rows without a ref included", () => {
  const trace = makeRunTrace(clock().now);
  trace.asked(1, "bruce springsteen born to run");
  trace.asked(2, "born to run");
  trace.answered(1, {
    outcome: "results",
    cached: false,
    found: [row("x"), { title: "no ref" }, row("y"), row("x"), row("song")],
  });
  trace.answered(2, { outcome: "results", cached: true, found: [row("song"), row("z")] });
  assert.deepEqual(trace.sources([track(0, "song", "spotify:track:song"), track(1, "x", "spotify:track:x")]), [
    { index: 0, source: "search", from: [1, 2], hits: [{ id: 1, rank: 5, of: 5 }, { id: 2, rank: 1, of: 2 }] },
    // a ref twice in one search: its first place
    { index: 1, source: "search", from: [1], hits: [{ id: 1, rank: 1, of: 5 }] },
  ]);
});

test("model calls: when each left, how long it took, what it came back with", () => {
  const c = clock();
  const trace = makeRunTrace(c.now);
  c.tick(10);
  assert.deepEqual(trace.modelCall(1), { n: 1, at: 10 });
  c.tick(20_000);
  assert.deepEqual(trace.modelAnswer(1, { searches: 2, committed: false }), {
    n: 1, at: 20_010, ms: 20_000, searches: 2, committed: false,
  });
  trace.modelCall(2);
  c.tick(9_000);
  trace.modelAnswer(2, { searches: 0, committed: true });
  c.tick(5);
  trace.modelCall(3);
  c.tick(100);
  assert.deepEqual(trace.modelAnswer(3, { failed: true }), { n: 3, at: 29_115, ms: 100, failed: true });
  trace.modelCall(4); // never came back
  assert.deepEqual(trace.report([]).calls, [
    { n: 1, at: 10, ms: 20_000, searches: 2, committed: false },
    { n: 2, at: 20_010, ms: 9_000, searches: 0, committed: true },
    { n: 3, at: 29_015, ms: 100, failed: true },
    { n: 4, at: 29_115 },
  ]);
});

test("search timing: the wait and the call are passed through; the sums count only calls made", () => {
  const c = clock();
  const trace = makeRunTrace(c.now);
  for (const id of [1, 2, 3, 4]) trace.asked(id, `q${id}`);
  c.tick(400);
  const live = trace.answered(1, { outcome: "results", cached: false, found: [row("a")] }, { waitMs: 0, callMs: 380 });
  assert.equal(live.ms, 400);
  assert.equal(live.waitMs, 0);
  assert.equal(live.callMs, 380);
  trace.answered(2, { outcome: "results", cached: true, found: [row("b")] }, { waitMs: 390, callMs: 2 });
  trace.answered(3, { outcome: "failed", cached: false }, { waitMs: 5, callMs: 100 });
  const refused = trace.answered(4, { outcome: "budget", cached: false }, { waitMs: 7 });
  assert.equal("callMs" in refused, false);
  // old callers: no timing, no new fields
  const t2 = makeRunTrace(clock().now);
  t2.asked(1, "q");
  const bare = t2.answered(1, { outcome: "budget", cached: false });
  assert.equal("waitMs" in bare, false);
  const r = trace.report([]);
  assert.equal(r.searches[0]!.callMs, 380);
  assert.equal(r.searches[0]!.waitMs, 0);
  assert.equal(r.searchCallMs, 482);
  assert.equal(r.searchLiveCallMs, 480);
});

test("check time is each song's resolving → resolved, summed, even when they overlap", () => {
  const c = clock();
  const trace = makeRunTrace(c.now);
  trace.checking(0);
  trace.checking(1);
  c.tick(300);
  trace.checked(1);
  c.tick(200);
  trace.checked(0);
  trace.checked(7); // never started: ignored
  assert.equal(trace.report([]).checkMs, 800);
});
