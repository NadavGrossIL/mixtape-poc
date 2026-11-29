// The run receipt's timeline: segments as wide as their share of the run, a
// short one raised to a visible minimum without reordering the rest, a phase
// that did not happen left out, and seconds that add up to the total shown.

import test from "node:test";
import assert from "node:assert";
import {
  MIN_SHARE,
  formatSeconds,
  labelsFit,
  runTimeline,
  segmentShares,
  wholeSeconds,
} from "../../client/src/runTimeline.ts";

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≈ ${b}`);

test("shares are proportional when every part clears the minimum", () => {
  const s = segmentShares([24000, 9000, 6000]);
  close(s[0]!, 24 / 39);
  close(s[1]!, 9 / 39);
  close(s[2]!, 6 / 39);
});

test("a tiny part is raised to the minimum, taken from the others in proportion", () => {
  const s = segmentShares([30000, 9700, 300]);
  close(sum(s), 1);
  close(s[2]!, MIN_SHARE);
  // the others keep their ratio and their order
  close(s[0]! / s[1]!, 30000 / 9700);
  assert.ok(s[0]! > s[1]! && s[1]! > s[2]!);
});

test("raising one part can push another under; both end at the minimum", () => {
  const s = segmentShares([1000, 50, 30], 0.3);
  close(sum(s), 1);
  close(s[1]!, 0.3);
  close(s[2]!, 0.3);
  close(s[0]!, 0.4);
});

test("whole seconds add up to the rounded total (largest remainder)", () => {
  // one by one these round to 24 + 9 + 7 = 40, against a 39s total
  const parts = [23600, 8600, 6800];
  assert.deepStrictEqual(wholeSeconds(parts), [24, 8, 7]);
  assert.strictEqual(sum(wholeSeconds(parts)), Math.round(sum(parts) / 1000));
});

test("formatSeconds: short seconds, minutes past a minute, <1s under one", () => {
  assert.strictEqual(formatSeconds(0), "<1s");
  assert.strictEqual(formatSeconds(39), "39s");
  assert.strictEqual(formatSeconds(65), "1m 5s");
});

test("runTimeline: a phase that did not happen is left out, not drawn at the minimum", () => {
  const t = runTimeline({ searchingMs: 0, writingMs: 9000, checkingMs: 6000, totalMs: 15000 })!;
  assert.deepStrictEqual(t.segments.map((s) => s.phase), ["writing", "checking"]);
  assert.strictEqual(t.total, "15s");
});

test("runTimeline: legend figures, total and the spoken sentence agree", () => {
  const t = runTimeline({ searchingMs: 24000, writingMs: 9000, checkingMs: 6000, totalMs: 39000 })!;
  assert.deepStrictEqual(t.segments.map((s) => s.label), ["24s", "9s", "6s"]);
  assert.strictEqual(t.total, "39s");
  assert.strictEqual(
    t.sentence,
    "The run took 39 seconds: 24 seconds searching Spotify, 9 seconds writing the songs, 6 seconds checking them on Spotify."
  );
});

test("runTimeline: a sub-second phase reads <1s and still shows", () => {
  const t = runTimeline({ searchingMs: 30000, writingMs: 9700, checkingMs: 300, totalMs: 40000 })!;
  assert.strictEqual(t.segments[2]!.label, "<1s");
  close(t.segments[2]!.share, MIN_SHARE);
  assert.match(t.sentence, /under a second checking/);
});

test("runTimeline: nothing to draw is null", () => {
  assert.strictEqual(runTimeline({ searchingMs: 0, writingMs: 0, checkingMs: 0, totalMs: 0 }), null);
});

test("labelsFit: direct labels only when every phase's words fit under its segment", () => {
  const wide = runTimeline({ searchingMs: 4000, writingMs: 3000, checkingMs: 8000, totalMs: 15000 })!;
  // 420px bar: 112px, 84px, 224px against ~79px, ~66px, ~112px of text
  assert.strictEqual(labelsFit(wide), true);
  const skewed = runTimeline({ searchingMs: 30000, writingMs: 9700, checkingMs: 300, totalMs: 40000 })!;
  assert.strictEqual(labelsFit(skewed), false);
  // a narrower bar can't hold what a wider one could
  assert.strictEqual(labelsFit(wide, 200), false);
});
