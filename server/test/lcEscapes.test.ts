// Letters the model spelled out as escapes are read as letters, and nothing else
// in a card changes.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readEscapes } from "../lc/escapes.ts";

const none = () => null;
const record = { name: "Jóga", artists: [{ name: "Björk" }] };
const song = (title: string, artist = "Björk") => ({ ref: "r1", title, artist, note: "" });

test("a spelled-out letter is read, however deep it sits", () => {
  for (const [written, read] of [
    ["Mot\\u00f6rhead", "Motörhead"],
    ["\\u00D6sterreich", "Österreich"],
    ["\\u05d9\\u05e8\\u05d7", "ירח"],
    ["\\ud83d\\ude42", "🙂"],
  ] as const) {
    assert.deepEqual(
      readEscapes({ vibe: written, tracks: { track_1: { ...song(written), note: `a ${written} b` } } }, none),
      { vibe: read, tracks: { track_1: { ...song(read), note: `a ${read} b` } } }
    );
  }
});

test("a text without one stays as it is, backslashes included", () => {
  const card = { title: "50% of $1", vibe: "AC\\DC, \\o/ and \\u00g1", n: 3, gone: null, tracks: [song("C:\\new")] };
  assert.deepEqual(readEscapes(card, none), card);
});

test("a title that lost its letter takes the name of the record it cites", () => {
  const damaged = song("J\\00f3ga");
  assert.equal(readEscapes({ tracks: [damaged] }, () => record).tracks[0]!.title, "Jóga");
  // not when the record is unknown, or is somebody else's
  assert.deepEqual(readEscapes(damaged, none), damaged);
  const other = song("J\\00f3ga", "Nirvana");
  assert.deepEqual(readEscapes(other, () => record), other);
  // nor when the model left the artist out: the card check says what is missing
  const { artist: _, ...nobody } = damaged;
  assert.deepEqual(readEscapes(nobody, () => record), nobody);
  // and a title that lost nothing keeps its own spelling
  for (const title of ["Joga", "J\\oga"]) assert.equal(readEscapes(song(title), () => record).title, title);
});
