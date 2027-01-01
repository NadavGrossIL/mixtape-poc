// The one log line per curator run. The numbers must be the run's own, and a
// missing or odd token count must never break a run or print NaN.

import test from "node:test";
import assert from "node:assert";
import { runSummary, tokensOf } from "../lc/runLog.ts";

test("a generate run: outcome, rounds, searches, tokens, seconds", () => {
  assert.equal(
    runSummary({ kind: "generate", outcome: "card", rounds: 3, liveSearches: 7, tokensIn: 12345, tokensCached: 9000, tokensOut: 890, ms: 28412 }),
    "[curator-lc] run generate: card | 3 rounds | 7 live searches | tokens 12345 in (9000 from the cache), 890 out | 28.4 s"
  );
});

test("singular words for one round and one search", () => {
  const line = runSummary({ kind: "generate", outcome: "no card", rounds: 1, liveSearches: 1, tokensIn: 0, tokensCached: 0, tokensOut: 0, ms: 900 });
  assert.match(line, /no card \| 1 round \| 1 live search \| tokens 0 in \(0 from the cache\), 0 out \| 0\.9 s$/);
});

test("an adjust says whether it continued the remembered thread", () => {
  const base = { kind: "adjust", outcome: "card", rounds: 2, liveSearches: 0, tokensIn: 1, tokensCached: 0, tokensOut: 1, ms: 1000 } as const;
  assert.match(runSummary({ ...base, remembered: true }), /run adjust \(remembered thread\): card/);
  assert.match(runSummary({ ...base, remembered: false }), /run adjust \(fresh thread\): card/);
});

test("the line carries numbers only — nothing a visitor typed can be in it", () => {
  const line = runSummary({ kind: "generate", outcome: "stopped", rounds: 0, liveSearches: 0, tokensIn: 0, tokensCached: 0, tokensOut: 0, ms: 0 });
  assert.equal(line, "[curator-lc] run generate: stopped | 0 rounds | 0 live searches | tokens 0 in (0 from the cache), 0 out | 0.0 s");
});

test("tokensOf reads LangChain's usage_metadata", () => {
  const usage_metadata = { input_tokens: 4200, output_tokens: 310, total_tokens: 4510 };
  assert.deepEqual(tokensOf({ usage_metadata }), { in: 4200, cached: 0, out: 310 });
  const details = { input_token_details: { cache_creation: 700, cache_read: 3000 } };
  assert.deepEqual(tokensOf({ usage_metadata: { ...usage_metadata, ...details } }), { in: 4200, cached: 3000, out: 310 });
});

test("tokensOf: missing or odd usage counts as zero, never NaN", () => {
  for (const m of [undefined, null, {}, { usage_metadata: null }, { usage_metadata: { input_tokens: "9", output_tokens: NaN } }, { usage_metadata: { input_tokens: -5, input_token_details: null } }]) {
    assert.deepEqual(tokensOf(m), { in: 0, cached: 0, out: 0 });
  }
});
