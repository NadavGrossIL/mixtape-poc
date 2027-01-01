// Which failures only a person can fix, and what the visitor is told about each.

import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyUpstream, makeOutageTracker, OFFLINE_COPY, BUSY_COPY } from "../outage.ts";

test("a Spotify error with a status is never an Anthropic outage", () => {
  const c = classifyUpstream({ status: 401, message: "Spotify API 401 on /v1/search" }, false);
  assert.equal(c.kind, null);
  assert.equal(c.message, null);
  assert.equal(c.persistent, false);
});

test("401/403 from Anthropic is a persistent auth outage", () => {
  for (const status of [401, 403]) {
    const c = classifyUpstream({ status, message: "invalid x-api-key" }, true);
    assert.equal(c.kind, "anthropic-auth");
    assert.equal(c.message, OFFLINE_COPY);
    assert.equal(c.persistent, true);
  }
});

test("the 2026-09-02 billing 400 is a persistent outage", () => {
  const c = classifyUpstream(
    {
      status: 400,
      message:
        '400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."}}',
    },
    true
  );
  assert.equal(c.kind, "anthropic-billing");
  assert.equal(c.message, OFFLINE_COPY);
  assert.equal(c.persistent, true);
});

// An error as the SDK words it: the status, then the body as JSON.
const answer = (status: number, type: string, message: string, details?: { error_code: string }) => ({
  status,
  message: `${status} ${JSON.stringify({ type: "error", error: { type, message, details } })}`,
});

for (const [what, err, kind] of [
  ["no way to pay (402)", answer(402, "billing_error", "Your payment method was declined."), "anthropic-billing"],
  [
    "the spend limit the owner set (400)",
    answer(400, "invalid_request_error", "You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC."),
    "anthropic-billing",
  ],
  [
    "the monthly limit of the API tier (429)",
    answer(429, "rate_limit_error", "Your organization is over its monthly limit.", { error_code: "enforced_spend_limit_reached" }),
    "anthropic-billing",
  ],
  ["a model Anthropic no longer has (404)", answer(404, "not_found_error", "model: claude-gone"), "anthropic-no-model"],
] as const) {
  test(`${what} is an outage a person has to fix`, () => {
    const outages = makeOutageTracker();
    const c = outages.note(err, true);
    assert.equal(c.kind, kind);
    assert.equal(c.message, OFFLINE_COPY);
    assert.equal(c.persistent, true);
    assert.equal(outages.current()?.kind, kind, "/healthz goes red for it");
  });
}

test("a 429 that clears by itself stays busy, whatever it says about usage", () => {
  for (const err of [
    answer(429, "rate_limit_error", "This request would exceed your organization's rate limit of 50,000 input tokens per minute. You can see the response headers for current usage."),
    answer(429, "rate_limit_error", "Your usage is growing faster than your ramp limit allows.", { error_code: "ramp_limit_exceeded" }),
  ]) {
    const c = classifyUpstream(err, true);
    assert.equal(c.kind, "anthropic-busy", err.message);
    assert.equal(c.persistent, false);
  }
});

test("an ordinary 400 (our own bad request) is not an outage", () => {
  const c = classifyUpstream({ status: 400, message: "max_tokens too large" }, true);
  assert.equal(c.kind, null);
});

test("429, 500, 529 are transient: busy copy, not persistent", () => {
  for (const status of [429, 500, 529]) {
    const c = classifyUpstream({ status, message: "overloaded" }, true);
    assert.equal(c.kind, "anthropic-busy");
    assert.equal(c.message, BUSY_COPY);
    assert.equal(c.persistent, false);
  }
});

test("a status-less error is not classified", () => {
  assert.equal(classifyUpstream({ message: "socket hang up" }, true).kind, null);
  assert.equal(classifyUpstream(null, true).kind, null);
});

test("tracker remembers only persistent failures and forgets on success", () => {
  const t = makeOutageTracker();
  assert.equal(t.current(), null);
  t.note({ status: 529, message: "overloaded" }, true);
  assert.equal(t.current(), null, "transient failures are not remembered");
  const c = t.note({ status: 401, message: "bad key" }, true, 1000);
  assert.equal(c.kind, "anthropic-auth");
  assert.deepEqual(t.current(), { kind: "anthropic-auth", since: 1000, message: "bad key" });
  t.note({ status: 429, message: "spotify" }, false);
  assert.equal(t.current()?.kind, "anthropic-auth", "a Spotify error does not overwrite it");
  t.clear();
  assert.equal(t.current(), null);
});
