// What a saved playlist says about itself on Spotify, whatever its vibe holds.

import { test } from "node:test";
import assert from "node:assert";
import { playlistDescription, DESCRIPTION_PREFIX, VIBE_MAX } from "../playlistDescription.ts";

const vibeOf = (d: string) => d.slice(`${DESCRIPTION_PREFIX} — “`.length, -1);

test("playlistDescription carries the vibe line after the Mixtape prefix", () => {
  assert.strictEqual(
    playlistDescription("For the long drive home, windows down."),
    "Made with Mixtape — “For the long drive home, windows down.”"
  );
});

test("no vibe falls back to the old description", () => {
  for (const v of [undefined, null, "", "   ", "“”", 42, { x: 1 }]) {
    assert.strictEqual(playlistDescription(v), "Made with Mixtape.");
  }
});

test("every description starts with the prefix the playlist picker filters on", () => {
  for (const v of ["x", "", "a".repeat(1000)]) {
    assert.ok(playlistDescription(v).startsWith(DESCRIPTION_PREFIX));
  }
});

test("client-sent junk is tidied before it lands on a public profile", () => {
  assert.strictEqual(
    playlistDescription('  "late\n\tnight"  <b>neon</b> '),
    "Made with Mixtape — “late night b neon /b”"
  );
  // a right-to-left override and a zero-width space can't disguise the text
  assert.strictEqual(playlistDescription("ab\u202ecd\u200bef"), "Made with Mixtape — “ab cd ef”");
});

test("no character that hides or reverses text gets through", () => {
  for (const c of "\u0000\u001f\u007f\u200b\u200c\u200e\u200f\u202a\u202e\u2066\u2069\ufeff") {
    assert.strictEqual(vibeOf(playlistDescription(`ab${c}cd`)), "ab cd", JSON.stringify(c));
  }
});

test("& and ' become characters Spotify's share previews don't double-escape", () => {
  assert.strictEqual(
    playlistDescription("Rock&roll for anyone who's ever sung along"),
    "Made with Mixtape — “Rock and roll for anyone who’s ever sung along”"
  );
});

test("a long vibe is capped in characters and keeps its closing quote", () => {
  const d = playlistDescription("a".repeat(1000));
  assert.strictEqual(vibeOf(d).length, VIBE_MAX);
  assert.ok(d.endsWith("”"));
  assert.ok(d.length <= 300, "inside Spotify's description limit");
});

test("an emoji made of joined parts stays in one piece", () => {
  const family = "\u{1F468}\u200d\u{1F469}\u200d\u{1F467}";
  assert.strictEqual(vibeOf(playlistDescription(`for the ${family}`)), `for the ${family}`);
});

test("the cap never cuts an emoji in half", () => {
  const d = playlistDescription("🎸".repeat(VIBE_MAX + 10));
  assert.strictEqual(Array.from(vibeOf(d)).length, VIBE_MAX);
  assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(d));
});
