// A save that can't work until tomorrow says so; every other save failure
// names what it left on Spotify. A dropped connection is told apart from a bug.

import test from "node:test";
import assert from "node:assert";
import { isNetworkFailure, SAVE_QUOTA_PREFIX } from "../../client/src/failures.ts";
import { saveNotice } from "../../client/src/messages.ts";
import { PRESS_REFUSAL } from "../pressCaps.ts";

// ── client side: a save that can't work until tomorrow (2026-11-29) ──
// Worded by messages.ts from the server's code; the quota wording is still a
// signal for a server that sends no code.

// the line the route's catch sends as an SSE `error` event (routes/runs.ts)
const QUOTA_LINE = "Spotify's daily limit for this app is used up — try again tomorrow.";

test("the quota prefix matches the server's own line", () => {
  assert.ok(QUOTA_LINE.startsWith(SAVE_QUOTA_PREFIX));
  assert.strictEqual(saveNotice({ kind: "failed", message: QUOTA_LINE, created: false }, { limited: true }).tone, "limit");
});

test("the daily save cap is a limit, whatever the body says", () => {
  assert.ok(PRESS_REFUSAL.length > 0);
  assert.strictEqual(saveNotice({ kind: "cap" }, { limited: true }).tone, "limit");
});

test("a fault's owner-facing text never reaches the visitor", () => {
  const n = saveNotice({ kind: "failed", message: "Pressing the playlist failed — check the server logs.", created: true }, { limited: true });
  assert.strictEqual(n.title, "Couldn't save to Spotify.");
  assert.ok(!JSON.stringify(n).includes("server logs"));
});

// ── client side: isNetworkFailure ──

// what each browser rejects fetch() or reader.read() with when the network is gone
const BROWSER_LINES = [
  "Failed to fetch", // Chrome, fetch
  "network error", // Chrome, reader.read()
  "Load failed", // Safari
  "The network connection was lost.", // Safari, mid-stream
  "NetworkError when attempting to fetch resource.", // Firefox
  "Error in body stream", // Firefox, mid-stream
];

test("each browser's network TypeError is a network failure", () => {
  for (const line of BROWSER_LINES) {
    assert.strictEqual(isNetworkFailure(new TypeError(line), true), true, line);
  }
});

test("a TypeError from a bug in our own code is not", () => {
  const bug = new TypeError("Cannot read properties of null (reading 'getReader')");
  assert.strictEqual(isNetworkFailure(bug, true), false);
  assert.strictEqual(isNetworkFailure(bug, undefined), false);
});

test("a plain Error with a network-ish message is not (only fetch throws TypeError)", () => {
  assert.strictEqual(isNetworkFailure(new Error("Failed to fetch"), true), false);
});

test("a browser that says it is offline is a network failure whatever was thrown", () => {
  assert.strictEqual(isNetworkFailure(new Error("generate failed"), false), true);
});
