// bringIntoView scrolls only when its target is not already in full view:
// on a laptop the alert or the pressed block lands in the panel beside the
// card, already on screen. The bottom inset keeps a phone's sticky save dock
// from counting as "in view".

import test from "node:test";
import assert from "node:assert";
import { COVERED_BOTTOM, inFullView } from "../../client/src/bringIntoView.ts";

test("inFullView: wholly on screen above the covered strip", () => {
  assert.strictEqual(inFullView({ top: 100, bottom: 300 }, 900), true);
  assert.strictEqual(inFullView({ top: 0, bottom: 900 - COVERED_BOTTOM }, 900), true);
});

test("inFullView: cut off at the top, below the fold, or under the dock", () => {
  assert.strictEqual(inFullView({ top: -1, bottom: 200 }, 900), false);
  assert.strictEqual(inFullView({ top: 850, bottom: 950 }, 900), false);
  assert.strictEqual(inFullView({ top: 700, bottom: 800 }, 900), false);
  assert.strictEqual(inFullView({ top: 700, bottom: 800 }, 900, 0), true);
});
