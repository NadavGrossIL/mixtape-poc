// The card on screen survives Back and a reload (client/src/currentCard.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CURRENT_KEY,
  parseCurrentCard,
  loadCurrentCard,
  saveCurrentCard,
  type StorageLike,
} from "../../client/src/currentCard.ts";
import { takesIdle } from "../../client/src/refineRun.ts";
import { newRunLog, runLogReducer } from "../../client/src/runLog.ts";

const track = (i: number) => ({
  ref: `r${i}`,
  artist: `Artist ${i}`,
  title: `Song ${i}`,
  note: `note ${i}`,
  resolved: true,
  spotifyUrl: `https://open.spotify.com/track/abc${i}`,
  spotifyUri: `spotify:track:abc${i}`,
  albumArt: `https://i.scdn.co/image/x${i}`,
  matchedName: `Artist ${i} — Song ${i}`,
  durationMs: 180000,
  year: 1999,
});
const card = () => ({
  title: "Four Guitars, One Fire",
  vibe: "for the circle",
  accent: "ember",
  prompt: "campfire",
  tracks: [1, 2, 3].map(track),
  threadId: "t-1",
  mode: "jam" as const,
});

function memory(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

test("a card saved for this tab comes back the same: mode, playlist and the day it was made included", () => {
  const s = memory();
  const current = {
    card: card(),
    cutAt: Date.UTC(2026, 11, 24),
    playlistUrl: "https://open.spotify.com/playlist/p1",
    savedToLibrary: true,
    takes: takesIdle,
  };
  saveCurrentCard(() => s, current);
  assert.deepEqual(loadCurrentCard(() => s), current);
});

test("the takes' run logs come back beside the card; a running or junk take is dropped", () => {
  let make = newRunLog("make", 1, "campfire");
  make = runLogReducer(make, { type: "curating", at: 10, arrival: 40 });
  make = runLogReducer(make, { type: "round", n: 1, at: 20, arrival: 50 });
  make = runLogReducer(make, { type: "rounded", n: 1, at: 780, ms: 760, searches: 1, arrival: 810 });
  make = runLogReducer(make, { type: "search", id: 1, query: "Toro y Moi", at: 800, arrival: 830 });
  make = runLogReducer(make, { type: "searched", id: 1, outcome: "results", cached: false, count: 10, ms: 400, waitMs: 100, callMs: 300, at: 1200, arrival: 1230 });
  make = runLogReducer(make, { type: "write", index: 0, artist: "A", title: "B", at: 2000, arrival: 2030 });
  make = runLogReducer(make, { type: "end", status: "done", trace: { searches: [], searchCount: 1, rounds: 2, tracks: [{ index: 0, source: "search", from: [1], hits: [{ id: 1, rank: 3, of: 10 }] }], phases: [], totalMs: 2100, searchLiveCallMs: 300 }, arrival: 2140 });
  make = runLogReducer(make, { type: "keys", keys: ["k0"] });
  const takes = { runs: [make, { ...newRunLog("refine", 2, "x") }, { nope: 1 }], current: 1, undone: [2], parents: { 2: 1 } };
  const got = parseCurrentCard(JSON.stringify({ card: card(), playlistUrl: null, takes }))!;
  assert.equal(got.takes!.runs.length, 1);
  assert.deepEqual(got.takes!.runs[0], make);
  assert.deepEqual([got.takes!.current, got.takes!.undone, got.takes!.parents], [1, [2], { 2: 1 }]);
  // an older stored card has none
  assert.deepEqual(parseCurrentCard(JSON.stringify({ card: card(), playlistUrl: null }))!.takes, takesIdle);
});

test("seven takes stored: take 1 and the take on the card come back (R2, 2026-11-29)", () => {
  const ended = (kind: "make" | "refine", take: number) =>
    runLogReducer(newRunLog(kind, take, kind === "make" ? "p" : `n${take}`), { type: "end", status: "done", arrival: 100 });
  const runs = [1, 2, 3, 4, 5, 6, 7].map((n) => ended(n === 1 ? "make" : "refine", n));
  const takes = { runs, current: 3, undone: [7, 6, 5, 4], parents: { 2: 1, 3: 2, 4: 3, 5: 3, 6: 3, 7: 3 } };
  const got = parseCurrentCard(JSON.stringify({ card: card(), playlistUrl: null, takes }))!.takes!;
  assert.deepEqual(got.runs.map((r) => r.take), [1, 2, 3, 6, 7]);
  assert.equal(got.current, 3);
});

test("a refine's note comes back after its run was trimmed; junk among the notes does not", () => {
  const takes = { current: 3, parents: { 2: 1, 3: 2 }, notes: { 2: "more brass", 3: "x".repeat(600), 4: 5, nope: "n" } };
  const got = parseCurrentCard(JSON.stringify({ card: card(), playlistUrl: null, takes }))!.takes!;
  assert.deepEqual(got.notes, { 2: "more brass", 3: "x".repeat(500) });
});

test("savedToLibrary without a pressed playlist is dropped", () => {
  const got = parseCurrentCard(JSON.stringify({ card: card(), playlistUrl: null, savedToLibrary: true }))!;
  assert.equal(got.savedToLibrary, false);
});

test("null clears it", () => {
  const s = memory();
  saveCurrentCard(() => s, { card: card(), playlistUrl: null });
  saveCurrentCard(() => s, null);
  assert.equal(s.data.has(CURRENT_KEY), false);
  assert.equal(loadCurrentCard(() => s), null);
});

test("nothing stored, junk or a wrong shape: no card", () => {
  for (const raw of [null, "", "{", "[]", "{}", JSON.stringify({ card: { title: "x" } })]) {
    assert.equal(parseCurrentCard(raw), null, String(raw));
  }
  assert.equal(parseCurrentCard(JSON.stringify({ card: { ...card(), tracks: [] } })), null);
  assert.equal(parseCurrentCard(JSON.stringify({ card: { ...card(), tracks: [1, 2, 3, 4, 5, 6, 7, 8, 9].map(track) } })), null);
});

test("a link that isn't Spotify's own https is dropped, and its track no longer counts as resolved", () => {
  const bad = card();
  bad.tracks[0] = { ...bad.tracks[0]!, spotifyUrl: "javascript:alert(1)", albumArt: "https://evil.example/x.png" };
  const got = parseCurrentCard(JSON.stringify({ card: bad, playlistUrl: "http://open.spotify.com/p" }))!;
  assert.equal(got.card.tracks[0]!.spotifyUrl, null);
  assert.equal(got.card.tracks[0]!.albumArt, null);
  assert.equal(got.card.tracks[0]!.resolved, false);
  assert.equal(got.playlistUrl, null);
  assert.equal(got.card.tracks[1]!.resolved, true);
});

test("an unknown mode is dropped, so the card is a mixtape", () => {
  const got = parseCurrentCard(JSON.stringify({ card: { ...card(), mode: "rave" } }))!;
  assert.equal("mode" in got.card, false);
});

test("blocked storage reads as no card and a write doesn't throw", () => {
  const blocked = () => {
    throw new Error("SecurityError");
  };
  assert.equal(loadCurrentCard(blocked), null);
  assert.doesNotThrow(() => saveCurrentCard(blocked, { card: card(), playlistUrl: null }));
});
