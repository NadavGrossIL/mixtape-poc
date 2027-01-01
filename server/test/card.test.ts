// A reorder moves exactly the dragged row and leaves the card it came from
// alone; the copied song list holds only verified songs; an unverified row's
// search link survives any title; unknown accents fall back to ember.

import test from "node:test";
import assert from "node:assert";
import {
  accentInkFor,
  cardTrackLabel,
  refinedLine,
  tracedKeys,
  changedTrackIds,
  dragAnnouncements,
  foundOnSpotify,
  replacedSongs,
  positionsOf,
  reorderTracks,
  sortableId,
  spotifySearchUrl,
  trackId,
  trackListText,
  verifiedCount,
  verifiedUris,
} from "../../client/src/card.ts";
import type { MixCard, Track } from "../../client/src/types.ts";
import { newRunLog, runLogReducer, type RunLog } from "../../client/src/runLog.ts";

const t = (artist: string, title: string, resolved = true): Track => ({
  artist,
  title,
  note: "",
  resolved,
  spotifyUri: resolved ? `spotify:track:${artist}${title}` : null,
});

const A = t("a", "1");
const B = t("b", "2");
const C = t("c", "3");
const D = t("d", "4");

const card = (tracks: Track[]): MixCard => ({ title: "x", vibe: "y", accent: "rose", tracks });

const ids = (c: MixCard) => c.tracks.map((x) => x.title);
const idOf = (c: MixCard, i: number) => {
  const track = c.tracks[i];
  assert.ok(track);
  return sortableId(track, i);
};

// ── sortableId ──

test("sortableId tells apart the same track at two positions", () => {
  assert.notStrictEqual(sortableId(A, 0), sortableId(A, 1));
});

test("an unresolved track's id is built from artist and title", () => {
  assert.strictEqual(sortableId(t("x", "y", false), 2), "x—y#2");
});

// ── reorderTracks ──

test("a row dragged down lands at the drop row's index", () => {
  const c = card([A, B, C, D]);
  assert.deepStrictEqual(ids(reorderTracks(c, idOf(c, 0), idOf(c, 2))), ["2", "3", "1", "4"]);
});

test("a row dragged up lands at the drop row's index", () => {
  const c = card([A, B, C, D]);
  assert.deepStrictEqual(ids(reorderTracks(c, idOf(c, 3), idOf(c, 1))), ["1", "4", "2", "3"]);
});

test("a repeated track moves by its position, not its first copy", () => {
  const c = card([A, B, A, C]);
  const moved = reorderTracks(c, idOf(c, 2), idOf(c, 0));
  assert.deepStrictEqual(ids(moved), ["1", "1", "2", "3"]);
  // the first copy is the one that came from index 2
  assert.strictEqual(moved.tracks[0], c.tracks[2]);
  assert.strictEqual(moved.tracks[3], C);
});

test("the card it came from is left untouched, and a new tracks array comes back", () => {
  const c = card([A, B, C]);
  const moved = reorderTracks(c, idOf(c, 0), idOf(c, 1));
  assert.deepStrictEqual(ids(c), ["1", "2", "3"]);
  assert.notStrictEqual(moved, c);
  assert.notStrictEqual(moved.tracks, c.tracks);
  assert.strictEqual(moved.title, c.title);
  assert.strictEqual(moved.accent, c.accent);
});

test("a drag is announced by song name and place, never by row id", () => {
  const { tracks } = card([A, B, C, t("Nirvana", "Lithium - Remastered 2011", false)]);
  const say = dragAnnouncements(tracks);
  const [a, , c, last] = tracks.map((x, i) => ({ id: sortableId(x, i) }));
  assert.ok(a && c && last);
  assert.strictEqual(say.onDragStart({ active: last }), "Holding Nirvana — Lithium, song 4 of 4.");
  // dnd-kit reports the row's own place right after the pick-up: the same
  // words, so a screen reader hears them once
  assert.strictEqual(say.onDragOver({ active: last, over: last }), say.onDragStart({ active: last }));
  assert.strictEqual(say.onDragOver({ active: last, over: a }), "Holding Nirvana — Lithium, song 1 of 4.");
  // the row takes the place it was dropped on
  assert.strictEqual(say.onDragEnd({ active: a, over: c }), "Dropped a — 1, song 3 of 4.");
  assert.strictEqual(say.onDragCancel({ active: c }), "Put back c — 3, song 3 of 4.");
});

// ── trackListText ──

test("the song list is artist — title lines of the verified songs only", () => {
  assert.strictEqual(
    trackListText([A, t("x", "gone", false), B]),
    "a — 1\nb — 2"
  );
  assert.strictEqual(trackListText([]), "");
});

// ── spotifySearchUrl ──

test("the search link encodes what would break a URL path", () => {
  assert.strictEqual(
    spotifySearchUrl(t("AC/DC", "Rock & Roll", false)),
    "https://open.spotify.com/search/AC%2FDC%20Rock%20%26%20Roll"
  );
});

test("the search link carries non-Latin text percent-encoded", () => {
  assert.strictEqual(
    spotifySearchUrl(t("אריק", "שיר", false)),
    `https://open.spotify.com/search/${encodeURIComponent("אריק שיר")}`
  );
});

// ── verifiedCount ──

test("a save and a share send the verified songs only, in the card's order", () => {
  assert.deepStrictEqual(verifiedUris([C, t("x", "y", false), A]), ["spotify:track:c3", "spotify:track:a1"]);
});

test("verifiedCount counts the resolved tracks", () => {
  assert.strictEqual(verifiedCount([A, t("x", "y", false), B]), 2);
  assert.strictEqual(verifiedCount([]), 0);
});

// ── accentInkFor ──

test("a known accent gets its ink", () => {
  assert.strictEqual(accentInkFor(card([A])), "#a92e5c");
});

test("an unknown or legacy accent, or no card, falls back to ember", () => {
  const ember = accentInkFor(null);
  assert.strictEqual(ember, "#a83a0a");
  assert.strictEqual(accentInkFor({ ...card([A]), accent: "sunset" }), ember);
  assert.strictEqual(accentInkFor({ ...card([A]), accent: "" }), ember);
});

// ── what a refine changed ──

test("changedTrackIds names the songs that are new in their place, and nothing else", () => {
  const X = t("x", "9");
  const Y = t("y", "8");
  assert.deepStrictEqual(changedTrackIds(card([A, B, C, D]), card([A, X, C, Y])), [
    "spotify:track:x9",
    "spotify:track:y8",
  ]);
  assert.deepStrictEqual(changedTrackIds(card([A, B]), card([A, B])), []);
});

test("an unverified replacement is named by artist and title", () => {
  const U = t("u", "7", false);
  assert.deepStrictEqual(changedTrackIds(card([A, B]), card([A, U])), ["u—7"]);
});

test("positionsOf follows the new songs through a reorder", () => {
  const X = t("x", "9");
  const after = card([A, X, C, D]);
  const ids = changedTrackIds(card([A, B, C, D]), after);
  assert.deepStrictEqual(positionsOf(after, ids), [1]);
  const moved = reorderTracks(after, sortableId(X, 1), sortableId(D, 3));
  assert.deepStrictEqual(positionsOf(moved, ids), [3]);
  assert.deepStrictEqual(positionsOf(moved, []), []);
});

test("foundOnSpotify says all, or how many of how many", () => {
  assert.strictEqual(foundOnSpotify([A, B, C]), "All 3 on Spotify");
  assert.strictEqual(foundOnSpotify([A, t("x", "9", false), C]), "2 of 3 on Spotify");
});

// ── takes (2026-11-29) ──

const log = (take: number, kind: RunLog["kind"], ask: string, extra: Partial<RunLog> = {}): RunLog => ({
  ...newRunLog(kind, take, ask),
  status: "done",
  ...extra,
});

test("cardTrackLabel: the song's place now, in display titles; null once it is gone", () => {
  const c = card([A, t("Jamiroquai", "Cosmic Girl - Remastered 2013"), C]);
  assert.strictEqual(cardTrackLabel(c, trackId(c.tracks[1]!)), "02 Jamiroquai — Cosmic Girl");
  assert.strictEqual(cardTrackLabel(c, "nope"), null);
  assert.strictEqual(cardTrackLabel(null, trackId(A)), null);
});

test("tracedKeys: a song's own key, or what a search produced in its take", () => {
  const one = runLogReducer(log(1, "make", "p", { sources: [
    { index: 0, source: "search", from: [1, 3] },
    { index: 1, source: "no-ref", from: [] },
    { index: 2, source: "search", from: [3] },
  ] }), { type: "keys", keys: ["k0", "k1", "k2"] });
  assert.deepStrictEqual(tracedKeys([one], { kind: "search", take: 1, id: 3 }), ["k0", "k2"]);
  assert.deepStrictEqual(tracedKeys([one], { kind: "search", take: 1, id: 2 }), []);
  assert.deepStrictEqual(tracedKeys([one], { kind: "search", take: 2, id: 3 }), [], "another take's search");
  assert.deepStrictEqual(tracedKeys([one], { kind: "track", key: "k1" }), ["k1"]);
  assert.deepStrictEqual(tracedKeys([one], null), []);
  assert.deepStrictEqual(tracedKeys([{ ...one, sources: null }], { kind: "search", take: 1, id: 3 }), [], "nothing before done");
});

test("tracedKeys: hostile sources light nothing (no NaN, no holes, no repeats)", () => {
  const sources = [
    { index: Number.NaN, source: "search", from: [3] },
    { index: -1, source: "search", from: [3] },
    { index: 1.5, source: "search", from: [3] },
    { index: 99, source: "search", from: [3] },
    { index: "0", source: "search", from: [3] },
    { source: "search", from: [3] },
    { index: 1, source: "search", from: null },
    { index: 2, source: "search", from: [3] },
    { index: 2, source: "search", from: [3] },
    { index: 0, source: "search", from: [3] },
  ] as unknown as NonNullable<Parameters<typeof log>[3]>["sources"];
  const one = runLogReducer(log(1, "make", "p", { sources }), { type: "keys", keys: ["k0", "k1", "k2"] });
  assert.deepStrictEqual(tracedKeys([one], { kind: "search", take: 1, id: 3 }), ["k2", "k0"]);
});

test("refinedLine: one note bare, two quoted, more counted", () => {
  assert.strictEqual(refinedLine([]), null);
  assert.strictEqual(refinedLine(["more instrumental"]), "more instrumental");
  assert.strictEqual(refinedLine(["a", "b"]), "“a”, then “b”");
  assert.strictEqual(refinedLine(["a", "b", "c"]), "+1 earlier, “b”, then “c”");
});

test("replacedSongs pairs each new song with the one in its place, by the new song's identity", () => {
  const before = card([A, B, C]);
  const after = card([A, D, C, t("e", "5")]);
  assert.deepStrictEqual(replacedSongs(before, after), [
    { id: trackId(D), was: { artist: "b", title: "2" } },
  ]); // the added fifth row replaced nothing
  assert.deepStrictEqual(replacedSongs(before, before), []);
});
