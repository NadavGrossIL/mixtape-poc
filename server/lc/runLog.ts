// One line in the server log per curator run.
//
// On a deployed host LangSmith tracing is off unless someone opts in
// (curatorLoader.ts), so what a run cost is in this line and in the owner's
// runs book (runsBook.ts): rounds, live searches, tokens and time. Tokens are
// the money. An adjust on a remembered thread re-sends the whole conversation,
// so its "in" number is the one to watch.
//
// Numbers only — never the prompt, the adjustment or the card.

type RunFacts = {
  kind: "generate" | "adjust" | "replace";
  // "card": a card was accepted. "no card": the run ended without one.
  // "stopped": the visitor left or the run was cut off.
  outcome: "card" | "no card" | "stopped";
  rounds: number;
  liveSearches: number; // searches that cost Spotify quota (cache hits do not)
  tokensIn: number;
  tokensCached: number; // of those, read from the prompt cache at a tenth of the price
  tokensOut: number;
  ms: number;
  // adjust only: did the run continue the card's remembered thread?
  remembered?: boolean;
};

// The token counts of one model answer, as LangChain reports them
// (`usage_metadata`). Missing or odd values count as zero: a log line must
// never be the reason a run fails.
function tokensOf(message: unknown): { in: number; cached: number; out: number } {
  type Usage = { input_tokens?: unknown; output_tokens?: unknown; input_token_details?: { cache_read?: unknown } | null };
  const u = (message as { usage_metadata?: Usage } | null)?.usage_metadata;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
  return { in: n(u?.input_tokens), cached: n(u?.input_token_details?.cache_read), out: n(u?.output_tokens) };
}

function runSummary(f: RunFacts): string {
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  return (
    `[curator-lc] run ${f.kind}` +
    (f.kind === "adjust" ? (f.remembered ? " (remembered thread)" : " (fresh thread)") : "") +
    `: ${f.outcome} | ${plural(f.rounds, "round")} | ` +
    `${plural(f.liveSearches, "live search").replace("searchs", "searches")} | ` +
    `tokens ${f.tokensIn} in (${f.tokensCached} from the cache), ${f.tokensOut} out | ${(f.ms / 1000).toFixed(1)} s`
  );
}

export type { RunFacts };
export { runSummary, tokensOf };
