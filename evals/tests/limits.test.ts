// limits: the word limits and the 8-different-songs rule, on known cards.

import test from "node:test";
import assert from "node:assert";
import path from "node:path";
import { LIMITS, countWords, limits } from "../graders/code/limits.ts";
import { readJson } from "../util.ts";
import { SYSTEM } from "../../server/curator.ts";
import { replaceMessage } from "../../server/lc/replaceSong.ts";

const fixture = () => readJson(path.join(import.meta.dirname, "..", "fixtures", "limits.json"));
const kinds = (entry: any) => limits.grade(entry)!.findings.map((f) => f.kind);

test("a word is a token with a letter or digit in it", () => {
  assert.strictEqual(countWords("For you — and me"), 4, "a lone dash is not a word");
  assert.strictEqual(countWords("rock 'n' roll & 1999 ..."), 4);
  assert.strictEqual(countWords("שיר קטן לערב"), 3, "every script counts, not only a-z");
  assert.strictEqual(countWords("call-and-response  don't\nstop"), 3);
  assert.strictEqual(countWords(" — "), 0);
  assert.strictEqual(countWords(undefined), 0);
});

test("the good card passes, exactly at every limit", () => {
  const { good } = fixture();
  // the fixture must really sit on the limits, or a grader one word too
  // strict would pass here unseen
  assert.strictEqual(countWords(good.card.title), LIMITS.title);
  assert.strictEqual(countWords(good.card.vibe), LIMITS.vibe);
  assert.strictEqual(countWords(good.card.tracks[1].note), LIMITS.note);
  assert.deepStrictEqual(limits.grade(good), { status: "pass", findings: [] });
});

test("the bad card fails, one word over each limit and with one song twice", () => {
  const { bad } = fixture();
  const got = limits.grade(bad)!;
  assert.strictEqual(got.status, "fail");
  assert.deepStrictEqual(
    got.findings.map(({ kind, track, detail }) => ({ kind, track, detail })),
    [
      { kind: "title", track: undefined, detail: "6 words, max 5" },
      { kind: "vibe", track: undefined, detail: "15 words, max 14" },
      { kind: "note", track: 3, detail: "19 words, max 18" },
      { kind: "repeat", track: 8, detail: "same song as track 4" },
    ]
  );
  assert.strictEqual(got.findings[0]!.text, bad.card.title, "the offending text is shown to the reader");
});

test("seven songs or nine is a fail", () => {
  const { good } = fixture();
  const tracks = good.card.tracks;
  assert.deepStrictEqual(kinds({ ...good, card: { ...good.card, tracks: tracks.slice(0, 7) } }), ["count"]);
  const ninth = { ref: "ref9", artist: "Sade", title: "By Your Side", note: "Soft." };
  assert.deepStrictEqual(kinds({ ...good, card: { ...good.card, tracks: [...tracks, ninth] } }), ["count"]);
});

test("one record under two names is a repeat; two missing refs are not", () => {
  const { good } = fixture();
  const withRefs = (a: string, b: string) => {
    const card = structuredClone(good.card);
    card.tracks[0].ref = a;
    card.tracks[5].ref = b;
    return { ...good, card };
  };
  assert.deepStrictEqual(kinds(withRefs("same", "same")), ["repeat"]);
  assert.deepStrictEqual(kinds(withRefs("none", "none")), []);
});

test("a cover by another artist is a different song", () => {
  const { good } = fixture();
  const card = structuredClone(good.card);
  card.tracks[0] = { ...card.tracks[0], artist: "Muse", title: "Dreams" };
  assert.deepStrictEqual(kinds({ ...good, card }), []);
});

test("blank text is a fail, not a short line", () => {
  const { good } = fixture();
  const card = structuredClone(good.card);
  card.vibe = " — ";
  delete card.tracks[2].note;
  assert.deepStrictEqual(kinds({ ...good, card }), ["blank", "blank"]);
});

test("the limits are the ones the curator is told", () => {
  assert.ok(SYSTEM.includes(`The title is max ${LIMITS.title} words; the vibe line is max ${LIMITS.vibe} words`));
  assert.ok(SYSTEM.includes(`Exactly ${LIMITS.songs} tracks`));
  assert.ok(replaceMessage(fixture().good.card, 0).includes(`Max ${LIMITS.note} words`));
});

test("one Spotify record under two names and two refs is a repeat", () => {
  const { good } = fixture();
  const card = structuredClone(good.card);
  card.tracks[0].spotifyUri = card.tracks[5].spotifyUri = "spotify:track:same";
  assert.deepStrictEqual(kinds({ ...good, card }), ["repeat"]);
  card.tracks[0].spotifyUri = card.tracks[5].spotifyUri = null;
  assert.deepStrictEqual(kinds({ ...good, card }), [], "two songs not found are not one song");
});
