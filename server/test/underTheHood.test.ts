// The run panel's "under the hood" preference (client/src/underTheHood.ts,
// 2026-11-29): closed by default, remembered per browser, and blocked or
// hand-edited storage leaves it closed instead of throwing.

import test from "node:test";
import assert from "node:assert";
import { HOOD_KEY, hoodLabel, readHoodOpen, writeHoodOpen } from "../../client/src/underTheHood.ts";

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};

test("closed by default; open once and it stays open; closed again and it stays closed", () => {
  const s = memory();
  assert.strictEqual(readHoodOpen(() => s), false);
  writeHoodOpen(() => s, true);
  assert.strictEqual(s.m.get(HOOD_KEY), "open");
  assert.strictEqual(readHoodOpen(() => s), true);
  writeHoodOpen(() => s, false);
  assert.strictEqual(readHoodOpen(() => s), false);
});

test("blocked or edited storage reads closed and never throws", () => {
  const throwing = () => {
    throw new Error("SecurityError");
  };
  assert.strictEqual(readHoodOpen(throwing), false);
  assert.doesNotThrow(() => writeHoodOpen(throwing, true));
  const broken = { getItem: () => { throw new Error("x"); }, setItem: () => { throw new Error("full"); } };
  assert.strictEqual(readHoodOpen(() => broken), false);
  assert.doesNotThrow(() => writeHoodOpen(() => broken, true));
  for (const v of ["true", "1", "OPEN", "", "null"]) {
    const s = memory();
    s.m.set(HOOD_KEY, v);
    assert.strictEqual(readHoodOpen(() => s), false, v);
  }
});

test("the control says what it does, open and closed, in each place", () => {
  assert.strictEqual(hoodLabel("record", false), "How it was made");
  assert.strictEqual(hoodLabel("record", true), "Hide how it was made");
  assert.strictEqual(hoodLabel("wait", false), "Show the steps");
  assert.strictEqual(hoodLabel("wait", true), "Hide the steps");
  assert.strictEqual(hoodLabel("halted", false), "See what it got through");
  assert.strictEqual(hoodLabel("halted", true), "Hide what it got through");
});
