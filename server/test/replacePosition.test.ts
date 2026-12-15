// The row a replace names must be a real row of the posted card, and a tab
// that predates the field must still be told apart from a bad value.

import test from "node:test";
import assert from "node:assert";
import { replacePosition } from "../replacePosition.ts";

test("every row of the card is a valid position, the first and the last included", () => {
  for (let i = 0; i < 8; i++) assert.strictEqual(replacePosition(i, 8), i);
});

test("no position at all is the old client, not an error", () => {
  assert.strictEqual(replacePosition(undefined, 8), null);
});

test("anything else is refused", () => {
  for (const bad of [-1, 8, 2.5, NaN, Infinity, "3", "", null, true, [3], {}]) {
    assert.deepStrictEqual(replacePosition(bad, 8), { error: "That song isn't on the mixtape." }, String(bad));
  }
  // the posted card's own length, not eight
  assert.deepStrictEqual(replacePosition(6, 6), { error: "That song isn't on the mixtape." });
});
