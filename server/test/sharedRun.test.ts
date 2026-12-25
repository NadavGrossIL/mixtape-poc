// What the adjust route and the evals share: only the changed rows are looked
// up, each lands in its own row, everything else on the card stays as it was,
// and a replace is refused when the matched song can't take the row.

import test from "node:test";
import assert from "node:assert";
import { REQUEST_SEARCH_BUDGET, mergeAdjust, resolveChanges } from "../sharedRun.ts";
import { makeSearchBudget } from "../searchBudget.ts";
import type { AdjustDiff } from "../curator.ts";
import type { WireCard, WireTrack } from "../wire.ts";

const row = (n: number, over: Partial<WireTrack> = {}): WireTrack => ({
  ref: `id${n}`,
  artist: `Artist ${n}`,
  title: `Song ${n}`,
  note: `note ${n}`,
  resolved: true,
  spotifyUri: `spotify:track:id${n}`,
  matchedName: `Artist ${n} — Song ${n}`,
  ...over,
});
const card = (over: Partial<WireCard> = {}): WireCard => ({
  title: "Slow Coffee",
  vibe: "rain on the window",
  accent: "ember",
  tracks: Array.from({ length: 8 }, (_, i) => row(i + 1)),
  threadId: "old-thread",
  prompt: "rainy sunday",
  ...over,
});
const change = (index: number, n: number): AdjustDiff["changes"][number] => ({
  index,
  track: { ref: `id${n}`, artist: `Artist ${n}`, title: `Song ${n}`, note: `note ${n}` },
});

test("one request may spend 30 searches", () => assert.equal(REQUEST_SEARCH_BUDGET, 30));

test("only the changed tracks are resolved, with the caller's watcher, signal and budget", async () => {
  const diff = { changes: [change(2, 20), change(7, 21)] };
  const signal = new AbortController().signal;
  const budget = makeSearchBudget(3);
  const onProgress = () => {};
  let asked: unknown[] = [];
  const resolved = await resolveChanges(
    diff,
    async (...args) => {
      asked = args;
      return args[0].map((t) => ({ ...t, resolved: true }));
    },
    { onProgress, signal, budget }
  );
  assert.deepEqual(asked, [diff.changes.map((c) => c.track), 3, onProgress, signal, budget]);
  assert.equal(resolved.length, 2);
});

test("each new row lands in its place; the other rows are the very same objects", () => {
  const before = card();
  const copy = structuredClone(before);
  const merged = mergeAdjust(before, { changes: [change(2, 20), change(7, 21)] }, null, [row(20), row(21)]);
  assert.deepEqual(merged.tracks.map((t) => t.title), [
    "Song 1", "Song 2", "Song 20", "Song 4", "Song 5", "Song 6", "Song 7", "Song 21",
  ]);
  for (const i of [0, 1, 3, 4, 5, 6]) assert.strictEqual(merged.tracks[i], before.tracks[i]);
  assert.deepEqual(before, copy, "the card that came in is not touched");
});

test("title, vibe, accent and thread move only when the diff has them", () => {
  const before = card({ mode: "jam" });
  assert.deepEqual(mergeAdjust(before, { changes: [] }, null, []), before);
  const merged = mergeAdjust(
    before,
    { changes: [], title: "New", vibe: "new vibe", accent: "rust", threadId: "new-thread" },
    null,
    []
  );
  assert.deepEqual(merged, { ...before, title: "New", vibe: "new vibe", accent: "rust", threadId: "new-thread" });
  // the wire's key order is the card's own
  assert.deepEqual(Object.keys(merged), Object.keys(before));
});

test("a replace Spotify can't match, or matches to a song on the card, is refused as no-card", () => {
  const diff = { changes: [change(3, 20)] };
  const refused = (found: WireTrack, why: RegExp) =>
    assert.throws(() => mergeAdjust(card(), diff, 3, [found]), (err: any) => {
      assert.equal(err.code, "no-card");
      assert.match(err.message, /^replace refused after matching: /);
      assert.match(err.message, why);
      return true;
    });
  refused(row(20, { resolved: false }), /Spotify could not find the song/);
  refused(row(20, { spotifyUri: "spotify:track:id1" }), /as track 1 /);
  assert.equal(mergeAdjust(card(), diff, 3, [row(20)]).tracks[3]!.title, "Song 20");
});

test("a refine is not held to the replace rule: an unmatched row is kept, marked unresolved", () => {
  const merged = mergeAdjust(card(), { changes: [change(0, 20)] }, null, [row(20, { resolved: false })]);
  assert.equal(merged.tracks[0]!.resolved, false);
});
