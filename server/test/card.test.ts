// A reorder moves exactly the dragged row and leaves the card it came from
// alone; the copied song list holds only verified songs; an unverified row's
// search link survives any title; unknown accents fall back to ember.

import test from "node:test";
import assert from "node:assert";
import {
  accentInkFor,
  changedTrackIds,
  foundOnSpotify,
  replacedSongs,
  positionsOf,
  reorderTracks,
  runReceipt,
  sortableId,
  spotifySearchUrl,
  trackId,
  trackListText,
  verifiedCount,
} from "../../client/src/card.ts";
import type { MixCard, Track } from "../../client/src/types.ts";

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

// The run receipt reports the generate run as it happened: no run, no
// receipt; a reorder is still "this"; a refine turns it into "the first
// version", whose counts stay the delivered card's.
test("runReceipt: nothing to report without a run or without songs", () => {
  const made = card([A, B]);
  assert.strictEqual(runReceipt([], [], null, made), null); // a restored card
  assert.strictEqual(runReceipt(["q"], [], made, made), null);
  assert.strictEqual(runReceipt(["q"], [undefined, undefined], made, made), null);
});

test("runReceipt counts the run: searches and songs written", () => {
  const made = card([A, t("x", "9", false), C]);
  const log = [{ artist: "a", title: "1" }, undefined, { artist: "c", title: "3" }];
  assert.deepStrictEqual(runReceipt(["q1", "q2"], log, made, made), {
    refined: false,
    searches: 2,
    written: 2, // a sparse slot is not a song
  });
});

test("runReceipt: a reorder is not a refine; a replaced song is", () => {
  const made = card([A, B, C]);
  const log = [A, B, C];
  const moved = reorderTracks(made, sortableId(A, 0), sortableId(C, 2));
  assert.strictEqual(runReceipt([], log, made, moved)!.refined, false);
  const refined = card([A, D, C]);
  const r = runReceipt([], log, made, refined)!;
  assert.strictEqual(r.refined, true);
  // still the first version's numbers
  assert.strictEqual(r.written, 3);
});

test("foundOnSpotify says all, or how many of how many", () => {
  assert.strictEqual(foundOnSpotify([A, B, C]), "all 3 found on Spotify");
  assert.strictEqual(foundOnSpotify([A, t("x", "9", false), C]), "2 of 3 found on Spotify");
});

test("replacedSongs pairs each new song with the one in its place, by the new song's identity", () => {
  const before = card([A, B, C]);
  const after = card([A, D, C, t("e", "5")]);
  assert.deepStrictEqual(replacedSongs(before, after), [
    { id: trackId(D), was: { artist: "b", title: "2" } },
  ]); // the added fifth row replaced nothing
  assert.deepStrictEqual(replacedSongs(before, before), []);
});
