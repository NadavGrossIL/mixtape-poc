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
      { index: 0, source: "search", from: [1, 3] },
      { index: 1, source: "search", from: [2] },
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
