// Every failure reaches the browser as one stable cause: the quota breaker,
// Anthropic's two verdicts, the run's own endings, a seed that can't be read
// — and a failed save says truthfully whether it left a playlist behind.

import test from "node:test";
import assert from "node:assert";
import { playlistLeft, runFailureCode, saveFailureCode } from "../failureCode.ts";
import { classifyUpstream } from "../outage.ts";

const none = classifyUpstream(null, false);
const anthropic = (status: number, message = "x") => {
  const err = Object.assign(new Error(message), { status });
  return { err, upstream: classifyUpstream(err, true) };
};

test("the quota breaker wins over everything", () => {
  const err = Object.assign(new Error("q"), { quotaExceeded: true, status: 429 });
  assert.equal(runFailureCode(err, none, "check"), "quota");
});

test("Anthropic: a dead key, no credit or no such model is offline, a 429 or 5xx is busy", () => {
  for (const [status, message, code] of [
    [401, "invalid x-api-key", "curator-offline"],
    [400, "Your credit balance is too low", "curator-offline"],
    [404, "model: claude-gone", "curator-offline"],
    [529, "overloaded", "curator-busy"],
    [429, "rate limited", "curator-busy"],
  ] as const) {
    const { err, upstream } = anthropic(status, message);
    assert.equal(runFailureCode(err, upstream, "curate"), code, `${status} ${message}`);
  }
});

test("the run's own endings carry their code; a foreign `code` is not ours", () => {
  assert.equal(runFailureCode(Object.assign(new Error("d"), { code: "deadline" }), none, "curate"), "deadline");
  assert.equal(runFailureCode(Object.assign(new Error("n"), { code: "no-card" }), none, "curate"), "no-card");
  assert.equal(runFailureCode(Object.assign(new Error("r"), { code: "ECONNRESET" }), none, "curate"), "failed");
});

test("a playlist Spotify won't give is the seed's failure, Spotify being down is not; a 401 is the account's", () => {
  const seed = (status?: number) => runFailureCode(Object.assign(new Error("x"), { status }), none, "seed");
  assert.deepEqual([400, 403, 404].map(seed), ["seed-unreadable", "seed-unreadable", "seed-unreadable"]);
  assert.deepEqual([500, 502, 503, undefined].map(seed), ["failed", "failed", "failed", "failed"]);
  assert.equal(seed(401), "spotify-auth");
  // the visitor's own login: no fault of ours, and the mixtape works without that playlist
  const refused = Object.assign(new Error("401"), { status: 401 });
  assert.equal(runFailureCode(refused, none, "seed", true), "seed-unreadable");
  for (const phase of ["curate", "check"] as const) assert.equal(runFailureCode(refused, none, phase, true), "spotify-auth");
  assert.equal(runFailureCode(new Error("?"), none, "check"), "failed");
  assert.equal(runFailureCode("a string", none, "curate"), "failed");
});

test("save: quota, a disconnected account, or the generic code", () => {
  assert.equal(saveFailureCode(Object.assign(new Error("q"), { quotaExceeded: true })), "quota");
  assert.equal(saveFailureCode(Object.assign(new Error("a"), { status: 401 })), "spotify-auth");
  assert.equal(saveFailureCode(new Error("500")), "save-failed");
});

test("a failed save: none when Spotify said no, discarded after it made one, exists once returned", () => {
  const no = Object.assign(new Error("no"), { status: 503 });
  assert.equal(playlistLeft(null, false, no), "none");
  assert.equal(playlistLeft("creating", false, no), "none");
  assert.equal(playlistLeft("adding", false, no), "discarded");
  assert.equal(playlistLeft("adding", true, no), "exists");
  // no answer at all: there may be one
  assert.equal(playlistLeft("creating", false, new DOMException("too slow", "TimeoutError")), undefined);
});
