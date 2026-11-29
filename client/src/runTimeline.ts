// Where a run's time went, for the run receipt's bar (RunReceipt.tsx): one
// segment per phase — searching Spotify, writing the songs, checking them —
// each as wide as its share of the run, and the seconds the legend prints.
// Pure, so the maths is unit-tested under Node (server/test/runTimeline.test.ts).
// The durations are the run's own (generationRun.ts runTiming), never
// estimated here (2026-11-29).

import type { RunTiming } from "./generationRun.ts";

export type Phase = "searching" | "writing" | "checking";

export interface TimelineSegment {
  phase: Phase;
  ms: number;
  // the width, as a fraction of the bar (the segments' shares sum to 1)
  share: number;
  // the legend's figure: "24s", or "<1s" for a phase that ran under a second
  label: string;
}

export interface Timeline {
  segments: TimelineSegment[];
  total: string;
  // the same facts as one sentence, for a screen reader (the bar is a picture)
  sentence: string;
}

// The narrowest a segment is drawn, as a fraction of the bar: ~17px of the
// laptop panel's 420px, enough to see and to tell its pattern apart. A
// 300ms check on a 40s run is 0.75% — drawn true it is a hairline nobody
// sees. The width it is given is taken from the others in proportion, so
// the order of sizes never changes and the legend still prints the truth.
export const MIN_SHARE = 0.04;

const PHASES: { phase: Phase; key: keyof RunTiming; said: string }[] = [
  { phase: "searching", key: "searchingMs", said: "searching Spotify" },
  { phase: "writing", key: "writingMs", said: "writing the songs" },
  { phase: "checking", key: "checkingMs", said: "checking them on Spotify" },
];

// Whole seconds, short: "39s", "1m 5s"; "<1s" for anything under half a second.
export function formatSeconds(seconds: number): string {
  if (seconds < 1) return "<1s";
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

// Each part in whole seconds such that the parts add up to the rounded
// whole (largest remainder): rounded one by one, 23.6 + 8.6 + 6.8 printed
// "24s · 9s · 7s — 39s", a sum a reader can check and find wrong.
export function wholeSeconds(parts: number[]): number[] {
  const sum = parts.reduce((a, b) => a + b, 0);
  const target = Math.round(sum / 1000);
  const exact = parts.map((ms) => ms / 1000);
  const out = exact.map(Math.floor);
  let left = target - out.reduce((a, b) => a + b, 0);
  const order = exact
    .map((x, i) => ({ i, frac: x - Math.floor(x) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    out[i]! += 1;
    left--;
  }
  return out;
}

// The shares, with every segment at least `min`: the short ones are raised
// to it and the rest shrink in proportion, repeated until none of them is
// pushed under it. Zero-length parts stay 0 (they are dropped before this).
export function segmentShares(parts: number[], min: number = MIN_SHARE): number[] {
  const sum = parts.reduce((a, b) => a + b, 0);
  if (sum <= 0) return parts.map(() => 0);
  const raw = parts.map((p) => p / sum);
  // a floor no set of parts could all meet is no floor
  if (min * parts.length >= 1) return raw;
  const floored = new Set<number>();
  for (;;) {
    const free = 1 - min * floored.size;
    const freeRaw = raw.reduce((a, r, i) => (floored.has(i) ? a : a + r), 0);
    const shares = raw.map((r, i) => (floored.has(i) ? min : (r / freeRaw) * free));
    const under = shares.findIndex((s, i) => !floored.has(i) && s < min);
    if (under === -1) return shares;
    floored.add(under);
  }
}

// The bar and its legend; null when there is nothing to draw (no time at all).
// A phase that did not happen (0ms) is left out of both, not drawn at the
// minimum width: a sliver would claim it ran.
export function runTimeline(timing: RunTiming): Timeline | null {
  const ran = PHASES.filter((p) => timing[p.key] > 0);
  if (ran.length === 0 || timing.totalMs <= 0) return null;
  const ms = ran.map((p) => timing[p.key]);
  const shares = segmentShares(ms);
  const secs = wholeSeconds(ms);
  const segments = ran.map((p, i) => ({
    phase: p.phase,
    ms: ms[i]!,
    share: shares[i]!,
    label: formatSeconds(secs[i]!),
  }));
  // runTiming's phases sum to its total exactly, so this is the same whole
  // the parts were rounded to
  const totalSecs = secs.reduce((a, b) => a + b, 0);
  const spoken = (s: number) => (s < 1 ? "under a second" : s === 1 ? "1 second" : `${s} seconds`);
  const sentence =
    `The run took ${spoken(totalSecs)}: ` +
    ran.map((p, i) => `${spoken(secs[i]!)} ${p.said}`).join(", ") +
    ".";
  return { segments, total: formatSeconds(totalSecs), sentence };
}

// Whether each phase's words fit under its own segment, so the legend can be
// direct labels — "searching 4s" left-aligned under the bar it names, the
// total after the last — instead of a key to match by pattern. All or none:
// a mix of both would read as two legends. The text is the receipt's 11px
// Space Mono, whose every glyph advances 0.6em (6.6px); `barPx` is the bar's
// width on the laptop panel (card.css), and `slack` keeps a label clear of
// the next segment's start.
export const BAR_PX = 420;
const CHAR_PX = 6.6;
export function directLabelText(t: Timeline, i: number): string {
  const s = t.segments[i]!;
  const last = i === t.segments.length - 1;
  return `${s.phase} ${s.label}` + (last ? ` · ${t.total} in all` : "");
}
export function labelsFit(t: Timeline, barPx: number = BAR_PX, slack = 10): boolean {
  return t.segments.every(
    (s, i) => directLabelText(t, i).length * CHAR_PX + slack <= s.share * barPx
  );
}
