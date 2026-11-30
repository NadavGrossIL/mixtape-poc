// "Use take N" (2026-11-30): each take's card is kept beside its run, and a
// take's tab offers to put it back on screen only while the server still
// holds that card among its trusted versions (trustedCards.ts) — so Save
// still gets its share page and the next refine its right parent. The
// replay at the end drives the real makeTrustedCards with the routes' own
// helpers and checks the client never offers a take the server lost.
import test from "node:test";
import assert from "node:assert/strict";
import {
  canUseTake,
  MAX_TAKES,
  nextTake,
  SERVER_VERSIONS,
  takesIdle,
  takesRun,
  refineIdle,
  refineRun,
  canUndo,
  canRedo,
  type Takes,
} from "../../client/src/refineRun.ts";
import { parseCurrentCard } from "../../client/src/currentCard.ts";
import { newRunLog } from "../../client/src/runLog.ts";
import type { MixCard } from "../../client/src/types.ts";
import { toShareCard, adjustedShareCard } from "../shares.ts";
import { makeTrustedCards, matchingVersion, parentFor, VERSIONS_PER_CARD } from "../trustedCards.ts";

const uri = (n: number) => `spotify:track:${String(n).padStart(22, "a")}`;
const track = (n: number) => ({
  artist: `Artist ${n}`,
  title: `Song ${n}`,
  note: `note ${n}`,
  resolved: true,
  spotifyUri: uri(n),
});
const card = (ns: number[], title = "Rain Tape", vibe = "wet streets"): MixCard =>
  ({ title, vibe, accent: "cobalt", tracks: ns.map(track), threadId: "t" }) as MixCard;
const done = (kind: "make" | "refine" | "replace", take: number) => ({
  ...newRunLog(kind, take, kind === "refine" ? `note ${take}` : ""),
  status: "done" as const,
});

const C1 = card([1, 2, 3]);
const C2 = card([1, 2, 4]);
const C3 = card([5, 2, 4]);

function threeTakes(): Takes {
  let t = takesRun(takesIdle, { type: "make", run: done("make", 1), card: C1 });
  t = takesRun(t, { type: "refined", run: done("refine", 2), parent: 1, before: C1, after: C2 });
  t = takesRun(t, { type: "refined", run: done("replace", 3), parent: 2, before: C2, after: C3 });
  return t;
}

test("the server keeps as many versions as the client replays", () => {
  assert.equal(SERVER_VERSIONS, VERSIONS_PER_CARD);
});

test("use take 1, then take 3: the very cards come back, the dot moves, nothing is marked undone", () => {
  let t = threeTakes();
  assert.equal(t.current, 3);
  assert.deepEqual([canUseTake(t, 1), canUseTake(t, 2), canUseTake(t, 3)], [true, true, false]);
  t = takesRun(t, { type: "used", take: 1, leaving: C3 });
  assert.equal(t.current, 1);
  assert.equal(t.cards[1], C1, "the very object, threadId and refs with it");
  assert.deepEqual(t.undone, []);
  assert.deepEqual([canUseTake(t, 1), canUseTake(t, 3)], [false, true]);
  t = takesRun(t, { type: "used", take: 3, leaving: C1 });
  assert.equal(t.current, 3);
  assert.equal(t.cards[3], C3);
  assert.equal(t.runs.length, 3, "nothing is lost either way");
});

test("a drag on the card is kept as that take's card when another take is used", () => {
  let t = threeTakes();
  const dragged = { ...C3, tracks: [...C3.tracks].reverse() };
  t = takesRun(t, { type: "used", take: 1, leaving: dragged });
  assert.equal(t.cards[3], dragged);
  // and the server still knows it: it matches a reshuffled card too
  assert.equal(canUseTake(t, 3), true);
});

test("a refine after use take 1 is made from take 1, numbered next, parent 1", () => {
  let t = threeTakes();
  t = takesRun(t, { type: "used", take: 1, leaving: C3 });
  assert.equal(nextTake(t), 4);
  const C4 = card([1, 9, 3]);
  t = takesRun(t, { type: "refined", run: done("refine", 4), parent: t.current, before: t.cards[1]!, after: C4 });
  assert.deepEqual([t.current, t.parents[4], t.cards[4]], [4, 1, C4]);
  // the server moved take 1 up behind 4, so 1 is still offered; 2 fell out
  // of its three (1, 3, 4 kept), so 2 is not
  assert.deepEqual([1, 2, 3].map((n) => canUseTake(t, n)), [true, false, true]);
});

test("using an undone take takes its undone mark off; a take on the card offers nothing", () => {
  let t = threeTakes();
  t = takesRun(t, { type: "undone", take: 3, backTo: 2 });
  assert.deepEqual(t.undone, [3]);
  assert.equal(canUseTake(t, 2), false, "already on the card");
  t = takesRun(t, { type: "used", take: 3, leaving: C2 });
  assert.deepEqual([t.current, t.undone], [3, []]);
  assert.equal(takesRun(t, { type: "used", take: 3, leaving: C3 }), t, "the take on the card: no change");
  assert.equal(takesRun(t, { type: "used", take: 9, leaving: C3 }), t, "no card kept: no change");
});

test("a take pushed out of the server's three versions is not offered", () => {
  let t = takesRun(takesIdle, { type: "make", run: done("make", 1), card: card([1]) });
  let prev = card([1]);
  for (let n = 2; n <= 4; n++) {
    const next = card([n]);
    t = takesRun(t, { type: "refined", run: done("refine", n), parent: n - 1, before: prev, after: next });
    prev = next;
  }
  // server: 2, 3, 4 kept (each child's parent moved up behind it)
  assert.deepEqual([1, 2, 3].map((n) => canUseTake(t, n)), [false, true, true]);
});

test("a trimmed take has no card and offers nothing; the cards stay bounded", () => {
  let t = takesRun(takesIdle, { type: "make", run: done("make", 1), card: card([1]) });
  let prev = card([1]);
  for (let n = 2; n <= 8; n++) {
    const next = card([n]);
    t = takesRun(t, { type: "refined", run: done("refine", n), parent: n - 1, before: prev, after: next });
    prev = next;
  }
  assert.deepEqual(t.runs.map((r) => r.take), [1, 5, 6, 7, 8]);
  assert.deepEqual(Object.keys(t.cards).map(Number), [1, 5, 6, 7, 8]);
  assert.ok(Object.keys(t.cards).length <= MAX_TAKES);
  assert.equal(canUseTake(t, 4), false);
});

test("a title change keeps each take under its own key; the merged count only hides more", () => {
  let t = takesRun(takesIdle, { type: "make", run: done("make", 1), card: C1 });
  const B = card([1, 2, 7], "Dry Tape");
  t = takesRun(t, { type: "refined", run: done("refine", 2), parent: 1, before: C1, after: B });
  assert.deepEqual([canUseTake(t, 1), canUseTake(t, 2)], [true, false]);
});

test("the refine state: leaving for another take drops the outcome and its undo/redo", () => {
  let s = refineRun(refineIdle, { type: "succeeded", before: C1, after: C2, typed: true, take: 2, parentTake: 1 });
  assert.equal(canUndo(s, C2), true);
  s = refineRun(s, { type: "left" });
  assert.deepEqual([s.outcome, s.previous], [null, null]);
  assert.deepEqual([canUndo(s, C2), canRedo(s, C1)], [false, false]);
});

test("the cards and the replay come back after a reload; junk reads as none", () => {
  const t = threeTakes();
  const back = parseCurrentCard(JSON.stringify({ card: C3, playlistUrl: null, takes: t }))!.takes!;
  // the stored card is read field by field (currentCard.ts toCard)
  const faces = (cs: Record<number, MixCard>) =>
    Object.entries(cs).map(([k, c]) => [k, c.title, c.tracks.map((x) => x.spotifyUri)]);
  assert.deepEqual(faces(back.cards), faces(t.cards));
  assert.deepEqual(back.trust, t.trust);
  assert.deepEqual([1, 2, 3].map((n) => canUseTake(back, n)), [true, true, false]);
  const junk = parseCurrentCard(
    JSON.stringify({ card: C3, playlistUrl: null, takes: { ...t, cards: { 1: { nope: 1 } }, trust: "x" } })
  )!.takes!;
  assert.deepEqual([junk.cards, junk.trust], [{}, { byKey: {}, any: [] }]);
  assert.equal(canUseTake(junk, 1), false);
});

// ── the replay against the real server code ──

// a small deterministic generator, so a failure names its seed
function rng(seed: number) {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 2 ** 32;
  };
}

test("replay: every take the client offers is one the server still holds (400 random sessions)", () => {
  const key = (c: MixCard) => `${c.title}\n${c.vibe}`;
  let offered = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const r = rng(seed);
    const server = makeTrustedCards();
    let fresh = 100;
    let screen = card([1, 2, 3, 4]);
    server.add(key(screen), toShareCard(screen));
    let t = takesRun(takesIdle, { type: "make", run: done("make", 1), card: screen });
    let lastRefine: { take: number; parent: number } | null = null;
    for (let step = 0; step < 14; step++) {
      const p = r();
      const usable = t.runs.map((x) => x.take).filter((n) => canUseTake(t, n));
      for (const n of usable) {
        offered++;
        const c = t.cards[n]!;
        assert.ok(matchingVersion(server.versions(key(c)), c), `seed ${seed} step ${step}: take ${n} offered, server lost it`);
      }
      if (p < 0.45 || !usable.length) {
        // a refine or replace from the card on screen; sometimes the title moves
        const i = Math.floor(r() * screen.tracks.length);
        const tracks = screen.tracks.map((x, j) => (j === i ? track(fresh++) : x));
        const title = r() < 0.25 ? (screen.title === "Rain Tape" ? "Dry Tape" : "Rain Tape") : screen.title;
        const after = { ...screen, title, tracks } as MixCard;
        const parentV = parentFor(server.versions(key(screen)), screen);
        server.add(key(after), adjustedShareCard(parentV, after, new Set([i])), parentV);
        const take = nextTake(t);
        lastRefine = { take, parent: t.current };
        t = takesRun(t, { type: "refined", run: done("refine", take), parent: t.current, before: screen, after });
        screen = after;
      } else if (p < 0.6 && lastRefine && t.current === lastRefine.take && t.cards[lastRefine.parent]) {
        // the one-level undo link
        screen = t.cards[lastRefine.parent]!;
        t = takesRun(t, { type: "undone", take: lastRefine.take, backTo: lastRefine.parent });
        lastRefine = null;
      } else if (p < 0.7) {
        // a drag: two rows swap places
        const tracks = [...screen.tracks];
        [tracks[0], tracks[1]] = [tracks[1]!, tracks[0]!];
        screen = { ...screen, tracks };
      } else {
        const n = usable[Math.floor(r() * usable.length)]!;
        const back = t.cards[n]!;
        t = takesRun(t, { type: "used", take: n, leaving: screen });
        screen = back;
        lastRefine = null;
      }
    }
  }
  assert.ok(offered > 1000, `the replay offered takes often enough to mean something (${offered})`);
});
