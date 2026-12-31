// Guards the share page's one rule — it shows only words this server's
// curator wrote, and only the tracks actually pressed — plus the link-preview
// rewrite (escaped, every tag) and the share-link helper the client uses.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  toShareCard,
  adjustedShareCard,
  cardForPress,
  makeShares,
  withShareMeta,
  shareMeta,
  setShareId,
  shareSetDecision,
  SET_ID_RE,
} from "../shares.ts";
import { shareUrlFor, sharedIdFrom } from "../../client/src/share.ts";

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
const card = (tracks = [track(1), track(2), track(3)]) => ({
  title: "Rain Tape",
  vibe: "wet streets",
  accent: "cobalt",
  prompt: "my secret prompt",
  threadId: "t-1",
  seed: { id: "s", name: "Private Seed" },
  tracks,
});

test("toShareCard keeps what the page shows and drops the prompt, seed and thread", () => {
  const s = toShareCard(card())!;
  assert.equal(s.title, "Rain Tape");
  assert.equal(s.tracks.length, 3);
  const raw = JSON.stringify(s);
  assert.ok(!raw.includes("secret") && !raw.includes("Private Seed") && !raw.includes("t-1"));
});

test("toShareCard refuses links that aren't Spotify's", () => {
  const s = toShareCard(
    card([track(1, { spotifyUrl: "javascript:alert(1)", albumArt: "https://evil.example/x.png" })]),
  )!;
  assert.equal(s.tracks[0]!.spotifyUrl, null);
  assert.equal(s.tracks[0]!.albumArt, null);
  assert.equal(toShareCard({ title: "x", tracks: [] }), null);
  assert.equal(toShareCard("nope"), null);
});

test("a refine's copy takes unchanged tracks from the trusted parent, not the browser", () => {
  const parent = toShareCard(card())!;
  const sentBack = card([
    track(1, { note: "ATTACKER TEXT" }), // unchanged position, forged note
    track(9), // the curator's replacement
    track(3),
  ]);
  const next = adjustedShareCard(parent, sentBack, new Set([1]))!;
  assert.equal(next.tracks[0]!.note, "note 1");
  assert.equal(next.tracks[1]!.title, "Song 9");
  assert.equal(adjustedShareCard(undefined, sentBack, new Set([1])), null);
  assert.equal(adjustedShareCard(parent, card([track(1)]), new Set()), null);
});

test("a refine's copy keeps the trusted title, vibe and accent, except those the curator changed", () => {
  const parent = toShareCard(card())!;
  const sentBack = { ...card([track(1), track(9), track(3)]), title: "Rain Tape!", vibe: "wet \u202Estreets<", accent: "rose" };
  const words = (said?: { title?: string; vibe?: string; accent?: string }) => {
    const { title, vibe, accent } = adjustedShareCard(parent, sentBack, new Set([1]), said)!;
    return [title, vibe, accent];
  };
  assert.deepEqual(words(), ["Rain Tape", "wet streets", "cobalt"]);
  assert.deepEqual(words({ title: "Dry Tape", accent: "ember" }), ["Dry Tape", "wet streets", "ember"]);
  assert.deepEqual(words({ vibe: "dust" }), ["Rain Tape", "dust", "cobalt"]);
});

test("a refine of a reshuffled card keeps the reshuffle: no song lost, none doubled", () => {
  const parent = toShareCard(card())!; // [1, 2, 3]
  // the screen showed [2, 1, 3]; the curator replaced row 0
  const sentBack = card([track(9), track(1), track(3)]);
  const next = adjustedShareCard(parent, sentBack, new Set([0]))!;
  assert.deepEqual(
    next.tracks.map((t) => t.title),
    ["Song 9", "Song 1", "Song 3"],
  );
});

test("cardForPress needs the verified tracks to be exactly the pressed uris", () => {
  const s = toShareCard(card([track(1), track(2, { resolved: false, spotifyUri: null }), track(3)]))!;
  const pressed = cardForPress(s, [uri(1), uri(3)])!;
  assert.deepEqual(pressed.tracks.map((t) => t.title), ["Song 1", "Song 3"]);
  assert.equal(cardForPress(s, [uri(3), uri(1)]), null);
  assert.equal(cardForPress(s, [uri(1)]), null);
  assert.equal(cardForPress(undefined, [uri(1)]), null);
});

test("shares persist per playlist and refuse ids that aren't Spotify's", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mixtape-shares-"));
  try {
    const shares = makeShares({ dir });
    const id = "A".repeat(22);
    shares.record(id, toShareCard(card())!);
    assert.equal(makeShares({ dir }).get(id)!.title, "Rain Tape");
    shares.record("../../etc/passwd", toShareCard(card())!);
    assert.equal(shares.get("../../etc/passwd"), null);
    assert.deepEqual(fs.readdirSync(path.join(dir, "shares")), [`${id}.json`]);
    fs.writeFileSync(path.join(dir, "shares", `${id}.json`), "{broken");
    assert.equal(shares.get(id), null);
    shares.remove(id);
    assert.equal(shares.get(id), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a page taken down stays down: not after a restart, and not by sharing the same set again", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mixtape-shares-"));
  try {
    const set = toShareCard({ ...card(), mode: "jam" })!;
    const id = setShareId(set);
    const shares = makeShares({ dir });
    assert.equal(shares.record(id, set), true);
    assert.equal(shares.isHidden(id), false);
    shares.remove(id);
    assert.deepEqual(fs.readdirSync(path.join(dir, "shares")), ["hidden.json"], "the page's own file is gone");
    // back all the same, as from a restored backup
    fs.writeFileSync(path.join(dir, "shares", `${id}.json`), JSON.stringify(set));
    for (const now of [shares, makeShares({ dir })]) {
      assert.equal(now.isHidden(id), true);
      assert.equal(now.record(id, set), false);
      assert.equal(now.get(id), null);
    }
    // another page is not affected, and an id that never had one is fine
    assert.equal(shares.record("B".repeat(23), set), true);
    shares.remove("C".repeat(22));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a page that can't be written is reported to the caller, and logged once", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mixtape-shares-"));
  try {
    fs.writeFileSync(path.join(dir, "shares"), "a file where the folder should be");
    const shares = makeShares({ dir });
    for (const id of ["A".repeat(22), "B".repeat(23)]) assert.equal(shares.record(id, toShareCard(card())!), false);
    assert.equal(warn.mock.callCount(), 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a takedown that can't be saved throws, and the page is down all the same, after a restart too", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mixtape-shares-"));
  try {
    const shares = makeShares({ dir });
    const id = "A".repeat(22);
    shares.record(id, toShareCard(card())!);
    fs.mkdirSync(path.join(dir, "shares", "hidden.json.tmp")); // a folder in the way: the list can't be written
    assert.throws(() => shares.remove(id));
    assert.equal(shares.get(id), null);
    assert.equal(makeShares({ dir }).get(id), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the preview rewrite escapes and hits every tag", () => {
  const html = fs.readFileSync(path.join(import.meta.dirname, "../../client/index.html"), "utf8");
  const meta = shareMeta({ title: `Tape "<b>"`, vibe: "a & b", tracks: [track(1), track(1), track(2)] });
  const out = withShareMeta(html, meta, "https://x.test/m/abc");
  assert.ok(!out.includes("<b>"));
  assert.ok(out.includes("<title>Tape &quot;&lt;b&gt;&quot; — a Mixtape</title>"));
  assert.equal(out.match(/Tape &quot;&lt;b&gt;&quot; — a Mixtape/g)!.length, 3); // title, og, twitter
  assert.equal(out.match(/a &amp; b/g)!.length, 3); // description, og, twitter
  assert.ok(out.includes('content="https://x.test/m/abc"'));
});

test("the preview names three artists, and says there are more only when there are", () => {
  const described = (...ns: number[]) => shareMeta({ title: "T", vibe: "v", tracks: ns.map((n) => track(n)) }).description;
  assert.ok(described(1, 1, 2).startsWith("“v” — Artist 1, Artist 2. Listen"));
  assert.ok(described(1, 2, 3).startsWith("“v” — Artist 1, Artist 2, Artist 3. Listen"));
  assert.ok(described(1, 2, 3, 4).startsWith("“v” — Artist 1, Artist 2, Artist 3 and more. Listen"));
});

test("a dollar sign in a title or a vibe reaches every tag as it was written", () => {
  const html = fs.readFileSync(path.join(import.meta.dirname, "../../client/index.html"), "utf8");
  const words = "$$ and $& and $'";
  const out = withShareMeta(html, shareMeta({ title: words, vibe: words }), "https://x.test/m/abc");
  // title, og:title, twitter:title, and the three descriptions
  assert.equal(out.split("$$ and $&amp; and $&#39;").length - 1, 6);
});

test("a mixtape with no stored tracks gets no stray period after its vibe", () => {
  assert.equal(
    shareMeta({ title: "T", vibe: "Only in English.", tracks: [] }).description,
    "“Only in English.” Listen on Spotify, or make your own.",
  );
  assert.equal(shareMeta({ title: "T", vibe: "" }).description, "A mixtape. Listen on Spotify, or make your own.");
});

test("the share link is /m/<id> on this site, from a Spotify playlist url", () => {
  const id = "B".repeat(22);
  assert.equal(shareUrlFor(`https://open.spotify.com/playlist/${id}?si=x`, "https://mix.test"), `https://mix.test/m/${id}`);
  // anything else falls back to the link it was given
  assert.equal(shareUrlFor("https://open.spotify.com/album/x", "https://mix.test"), "https://open.spotify.com/album/x");
  assert.equal(sharedIdFrom(`/m/${id}`), id);
  assert.equal(sharedIdFrom(`/m/${id}/`), id);
  assert.equal(sharedIdFrom("/m/short"), null);
  // a shared jam set's id is 23 chars (shares.ts setShareId)
  assert.equal(sharedIdFrom(`/m/${"C".repeat(23)}`), "C".repeat(23));
  assert.equal(sharedIdFrom(`/m/${"C".repeat(24)}`), null);
  assert.equal(sharedIdFrom("/"), null);
});

// ── jam sets: the page keeps the jam look, and one can be shared unsaved ──

test("toShareCard keeps mode only when it is exactly jam; a mix card has no mode key", () => {
  assert.equal(toShareCard({ ...card(), mode: "jam" })!.mode, "jam");
  for (const mode of [undefined, "mix", "JAM", 1, { x: 1 }]) {
    const s = toShareCard({ ...card(), mode })!;
    assert.ok(!("mode" in s), `mode ${String(mode)} must leave no key`);
  }
  // byte-identical to what a mix share file was before jam sets existed
  assert.equal(
    JSON.stringify(toShareCard(card())),
    JSON.stringify({ title: "Rain Tape", vibe: "wet streets", accent: "cobalt", tracks: toShareCard(card())!.tracks }),
  );
});

test("a refine's copy takes its mode from the trusted parent, never the browser", () => {
  const jamParent = toShareCard({ ...card(), mode: "jam" })!;
  assert.equal(adjustedShareCard(jamParent, card(), new Set())!.mode, "jam");
  const mixParent = toShareCard(card())!;
  const forged = adjustedShareCard(mixParent, { ...card(), mode: "jam" }, new Set())!;
  assert.ok(!("mode" in forged));
});

test("cardForPress keeps the jam mode", () => {
  const s = toShareCard({ ...card(), mode: "jam" })!;
  assert.equal(cardForPress(s, [uri(1), uri(2), uri(3)])!.mode, "jam");
});

test("a set's share id is 23 base62 chars, the same for the same card, different for another", () => {
  const a = toShareCard({ ...card(), mode: "jam" })!;
  const b = toShareCard({ ...card([track(1), track(2), track(4)]), mode: "jam" })!;
  const id = setShareId(a);
  assert.match(id, /^[A-Za-z0-9]{23}$/);
  assert.ok(SET_ID_RE.test(id));
  assert.equal(setShareId(structuredClone(a)), id);
  assert.notEqual(setShareId(b), id);
  // a playlist id is 22: the two can never collide
  assert.ok(!SET_ID_RE.test("A".repeat(22)));
  for (let n = 0; n < 200; n++) assert.equal(setShareId({ ...a, title: `t${n}` }).length, 23);
});

test("shares accept a playlist id (22) or a set id (23), nothing else", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mixtape-shares-"));
  try {
    const shares = makeShares({ dir });
    const s = toShareCard({ ...card(), mode: "jam" })!;
    for (const id of ["A".repeat(22), "B".repeat(23)]) {
      shares.record(id, s);
      assert.equal(shares.get(id)!.mode, "jam");
    }
    for (const id of ["C".repeat(21), "D".repeat(24), "E".repeat(22) + "!"]) {
      shares.record(id, s);
      assert.equal(shares.get(id), null);
    }
    assert.deepEqual(fs.readdirSync(path.join(dir, "shares")).sort(), [`${"A".repeat(22)}.json`, `${"B".repeat(23)}.json`]);
    shares.remove("B".repeat(23));
    assert.equal(shares.get("B".repeat(23)), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("shareSetDecision: only the curator's own jam card, with exactly these tracks", () => {
  const jam = toShareCard({ ...card([track(1), track(2, { resolved: false, spotifyUri: null }), track(3)]), mode: "jam" })!;
  const ok = shareSetDecision(jam, [uri(1), uri(3)]);
  assert.ok("card" in ok);
  assert.deepEqual(ok.card.tracks.map((t) => t.title), ["Song 1", "Song 3"]);
  assert.equal(ok.card.mode, "jam");
  assert.equal(ok.id, setShareId(ok.card));

  const none = shareSetDecision(undefined, [uri(1)]);
  assert.ok("error" in none && none.status === 404);
  assert.equal(none.error, "This set can't be shared — make it again.");

  // a reshuffled set shares in the band's order, under the same id (one file per set)
  const reshuffled = shareSetDecision(jam, [uri(3), uri(1)]);
  assert.ok("card" in reshuffled);
  assert.deepEqual(reshuffled.card.tracks.map((t) => t.title), ["Song 3", "Song 1"]);
  assert.equal(reshuffled.id, ok.id);

  // a track that isn't on the card, one missing, or one twice gets nothing
  for (const bad of [[uri(1), uri(4)], [uri(1)], [uri(1), uri(1)], [uri(1), uri(3), uri(4)]]) {
    const r = shareSetDecision(jam, bad);
    assert.ok("error" in r && r.status === 404, JSON.stringify(bad));
  }

  const mix = shareSetDecision(toShareCard(card())!, [uri(1), uri(2), uri(3)]);
  assert.ok("error" in mix && mix.status === 400);
});

test("a jam share says so in its link preview; a mix one is unchanged", () => {
  const mix = shareMeta({ title: "T", vibe: "v" });
  assert.equal(mix.description, "“v” Listen on Spotify, or make your own.");
  const jam = shareMeta({ title: "T", vibe: "v", mode: "jam" });
  assert.ok(jam.description.includes("jam set"));
});
