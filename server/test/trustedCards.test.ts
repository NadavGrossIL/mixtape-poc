// Guards undo after a refine: the card the browser had before the last
// refine is still one the server trusts — for the press's share page, a jam
// share and the next refine — while the browser's card only ever SELECTS a
// curator-written version and never puts its own words on the page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { toShareCard, adjustedShareCard, type ShareCard } from "../shares.ts";
import { hasCardSongs, makeTrustedCards, matchingVersion, parentFor, pressedCard, sharedSet } from "../trustedCards.ts";

const uri = (n: number) => `spotify:track:${String(n).padStart(22, "a")}`;
const track = (n: number, extra: Record<string, unknown> = {}) => ({
  artist: `Artist ${n}`,
  title: `Song ${n}`,
  note: `note ${n}`,
  resolved: true,
  spotifyUri: uri(n),
  spotifyUrl: `https://open.spotify.com/track/${n}`,
  albumArt: `https://i.scdn.co/image/${n}`,
  ...extra,
});
// a card as the browser holds it (wire shape: prompt, thread, ref ride along)
const wire = (tracks: ReturnType<typeof track>[], extra: Record<string, unknown> = {}) => ({
  title: "Rain Tape",
  vibe: "wet streets",
  accent: "cobalt",
  tracks,
  threadId: "t-1",
  prompt: "rain",
  mode: "jam" as const,
  ...extra,
});
const KEY = "Rain Tape\nwet streets";
const uris = (c: { tracks: { spotifyUri: string }[] }) => c.tracks.map((t) => t.spotifyUri);

// What the routes do, with the route's own helpers: generate records A; a
// refine picks its parent from what the browser sent and records the child.
function generate(t: ReturnType<typeof makeTrustedCards>, a: ReturnType<typeof wire>) {
  t.add(KEY, toShareCard(a));
}
function refine(t: ReturnType<typeof makeTrustedCards>, sent: ReturnType<typeof wire>, merged: ReturnType<typeof wire>, changed: number[]) {
  const parent = parentFor(t.versions(KEY), sent);
  t.add(KEY, adjustedShareCard(parent, merged, new Set(changed)), parent);
}

const A = wire([track(1), track(2), track(3)]);
const B = wire([track(1), track(9), track(3)]); // refine replaced slot 2
const C = wire([track(7), track(2), track(3)]); // a refine of A, after the undo

test("the diagnosis: one slot per key — a refine that keeps the title loses the card before it", () => {
  const t = makeTrustedCards(500, 1);
  generate(t, A);
  refine(t, A, B, [1]);
  assert.equal(pressedCard(t.versions(KEY), uris(A)), null);
  assert.equal(sharedSet(t.versions(KEY), uris(A)).hasOwnProperty("error"), true);
});

test("after an undo the pre-refine card still saves with a page and shares without saving", () => {
  const t = makeTrustedCards();
  generate(t, A);
  refine(t, A, B, [1]);
  const pressed = pressedCard(t.versions(KEY), uris(A), A)!;
  assert.deepEqual(pressed.tracks.map((x) => x.title), ["Song 1", "Song 2", "Song 3"]);
  const shared = sharedSet(t.versions(KEY), uris(A), A);
  assert.ok(!("error" in shared));
  assert.deepEqual(shared.card.tracks.map((x) => x.title), ["Song 1", "Song 2", "Song 3"]);
  // the refined card works as before
  assert.ok(pressedCard(t.versions(KEY), uris(B)));
  assert.ok(!("error" in sharedSet(t.versions(KEY), uris(B))));
});

test("a refine after an undo is built from the card on screen, and can be undone again", () => {
  const t = makeTrustedCards(500, 2); // the tightest bound one undo needs
  generate(t, A);
  refine(t, A, B, [1]);
  refine(t, A, C, [0]); // undo, then refine again
  // the new copy is A with slot 1 replaced — not B's slot 2 leaking in
  const now = t.get(KEY)!;
  assert.deepEqual(now.tracks.map((x) => x.title), ["Song 7", "Song 2", "Song 3"]);
  assert.ok(pressedCard(t.versions(KEY), uris(C)));
  // undo C: A was moved up behind its child, so it survived the bound
  assert.ok(pressedCard(t.versions(KEY), uris(A)));
  assert.equal(pressedCard(t.versions(KEY), uris(B)), null); // B is the one let go
});

test("a single-song replace after an undo works the same way", () => {
  const t = makeTrustedCards();
  generate(t, A);
  refine(t, A, B, [1]);
  refine(t, A, wire([track(1), track(2), track(8)]), [2]);
  assert.deepEqual(t.get(KEY)!.tracks.map((x) => x.title), ["Song 1", "Song 2", "Song 8"]);
});

test("the browser's card only selects: a forged note matches nothing and is never stored", () => {
  const t = makeTrustedCards();
  generate(t, A);
  refine(t, A, B, [1]);
  const forged = wire([track(1, { note: "ATTACKER TEXT" }), track(2), track(3)]);
  assert.equal(matchingVersion(t.versions(KEY), forged), undefined);
  // falls back to the newest, as one slot always did
  assert.equal(parentFor(t.versions(KEY), forged), t.get(KEY));
  // a press with the forged card as selector still gets the curator's words
  const pressed = pressedCard(t.versions(KEY), uris(A), forged)!;
  assert.equal(pressed.tracks[0]!.note, "note 1");
  refine(t, forged, wire([track(1, { note: "ATTACKER TEXT" }), track(9), track(3)]), [1]);
  assert.ok(!JSON.stringify(t.versions(KEY)).includes("ATTACKER"));
  // a forged mode never selects a different version: mode is not compared, and stays the stored one's
  assert.equal(matchingVersion(t.versions(KEY), { ...A, mode: "mix" })?.mode, "jam");
});

test("same uris, different words (a notes-only refine): the card sent picks the version", () => {
  const t = makeTrustedCards();
  generate(t, A);
  const notes = wire([track(1, { note: "new note" }), track(2), track(3)]);
  refine(t, A, notes, [0]);
  // without a card the newest wins — what the press sent before undo existed
  assert.equal(pressedCard(t.versions(KEY), uris(A))!.tracks[0]!.note, "new note");
  // with the undone card on screen, its own words
  assert.equal(pressedCard(t.versions(KEY), uris(A), A)!.tracks[0]!.note, "note 1");
  const shared = sharedSet(t.versions(KEY), uris(A), A);
  assert.ok(!("error" in shared) && shared.card.tracks[0]!.note === "note 1");
  // an accent-only refine is told apart the same way
  const t2 = makeTrustedCards();
  generate(t2, A);
  refine(t2, A, wire(A.tracks, { accent: "rose" }), []);
  assert.equal(pressedCard(t2.versions(KEY), uris(A), A)!.accent, "cobalt");
  assert.equal(pressedCard(t2.versions(KEY), uris(A))!.accent, "rose");
});

test("a reshuffled jam set still finds its version; a mix card is still refused a share", () => {
  const t = makeTrustedCards();
  generate(t, A);
  refine(t, A, B, [1]);
  const shuffled = [uri(3), uri(1), uri(2)];
  const shared = sharedSet(t.versions(KEY), shuffled, wire([track(3), track(1), track(2)]));
  assert.ok(!("error" in shared));
  assert.deepEqual(shared.card.tracks.map((x) => x.title), ["Song 3", "Song 1", "Song 2"]);
  const mix = makeTrustedCards();
  mix.add(KEY, toShareCard({ ...A, mode: undefined }));
  const refused = sharedSet(mix.versions(KEY), uris(A));
  assert.ok("error" in refused && refused.status === 400);
  const gone = sharedSet(mix.versions(KEY), [uri(5)]);
  assert.ok("error" in gone && gone.status === 404);
});

test("bounded: keys oldest-evicted, versions per key capped, duplicates kept once", () => {
  const t = makeTrustedCards(2, 2);
  const s = toShareCard(A)!;
  t.add("a", s);
  t.add("b", s);
  t.add("a", s); // refreshed, and not a second copy
  assert.equal(t.versions("a").length, 1);
  t.add("c", s);
  t.add("d", null); // ignored
  assert.ok(t.get("a") && t.get("c") && !t.get("b") && !t.get("d"));
  const v = (n: number) => toShareCard(wire([track(n)])) as ShareCard;
  t.add("a", v(1));
  t.add("a", v(2));
  t.add("a", v(3));
  assert.deepEqual(t.versions("a").map((x) => x.tracks[0]!.title), ["Song 3", "Song 2"]);
  // a parent equal to its child is not doubled
  t.add("a", v(3), t.get("a"));
  assert.equal(t.versions("a").length, 2);
});

// ── the shelf: "fresh off the press" lists a save only for the card's songs ──

test("a save with other songs under a curated title is not the card's", () => {
  const t = makeTrustedCards();
  generate(t, A);
  const real = uris(A);
  assert.ok(hasCardSongs(t.versions(KEY), real));
  assert.ok(!hasCardSongs(t.versions(KEY), [uri(91), uri(92), uri(93)]), "all swapped");
  assert.ok(!hasCardSongs(t.versions(KEY), [real[0]!, real[1]!, uri(93)]), "one swapped");
  assert.ok(!hasCardSongs(t.versions(KEY), [...real, uri(94)]), "one added");
  assert.ok(!hasCardSongs(t.versions(KEY), real.slice(1)), "one missing");
  assert.ok(!hasCardSongs(t.versions(KEY), [real[0]!, real[0]!, real[1]!]), "one doubled");
  assert.ok(!hasCardSongs(t.versions("Forged\ntitle"), real), "a card this server never wrote");
});

test("dragging songs into another order still counts as the card's", () => {
  const t = makeTrustedCards();
  generate(t, A);
  assert.ok(hasCardSongs(t.versions(KEY), uris(A).reverse()));
});

test("an unverified song is left out of the comparison, as it is of the playlist", () => {
  const t = makeTrustedCards();
  t.add(KEY, toShareCard(wire([track(1), track(2, { resolved: false, spotifyUri: null }), track(3)])));
  assert.ok(hasCardSongs(t.versions(KEY), [uri(1), uri(3)]));
});

test("the card before and after a refine both count", () => {
  const t = makeTrustedCards();
  generate(t, A);
  refine(t, A, B, [1]);
  assert.ok(hasCardSongs(t.versions(KEY), uris(A)));
  assert.ok(hasCardSongs(t.versions(KEY), uris(B)));
});

// ── the share page of a saved mixtape: any order of the card's own songs ──

test("a reordered save gets its page, listing the songs in the visitor's order", () => {
  const t = makeTrustedCards();
  generate(t, A);
  const dragged = { ...A, tracks: [A.tracks[1]!, A.tracks[0]!, A.tracks[2]!] };
  for (const sent of [undefined, dragged]) {
    const page = pressedCard(t.versions(KEY), uris(dragged), sent)!;
    assert.deepEqual(page.tracks.map((x) => x.title), ["Song 2", "Song 1", "Song 3"]);
    assert.deepEqual(page.tracks.map((x) => x.note), ["note 2", "note 1", "note 3"], "each note stays with its song");
  }
  // the stored copy keeps the curator's order
  assert.deepEqual(t.get(KEY)!.tracks.map((x) => x.title), ["Song 1", "Song 2", "Song 3"]);
});

test("a reordered save still gets no page for any other set of songs", () => {
  const t = makeTrustedCards();
  generate(t, A);
  const [a, b, c] = uris(A) as [string, string, string];
  assert.equal(pressedCard(t.versions(KEY), [b, a, uri(93)]), null, "one swapped");
  assert.equal(pressedCard(t.versions(KEY), [c, a]), null, "one missing");
  assert.equal(pressedCard(t.versions(KEY), [c, b, a, uri(94)]), null, "one added");
  assert.equal(pressedCard(t.versions(KEY), [b, b, a]), null, "one doubled");
});

test("a reordered save after a notes-only refine shows the notes that were on screen", () => {
  const t = makeTrustedCards();
  generate(t, A);
  refine(t, A, wire([track(1, { note: "new note" }), track(2), track(3)]), [0]);
  // undone back to A, then dragged: both versions hold these songs
  const dragged = { ...A, tracks: [...A.tracks].reverse() };
  assert.equal(pressedCard(t.versions(KEY), uris(dragged), dragged)!.tracks[2]!.note, "note 1");
});
