import type { BookSearchOutcome, BookSummary } from "../types.ts";
import { fmtPct } from "../runsData.ts";

// Spotify searches across the window: how many the cache answered (no quota
// spent) and how many a run asks for — the two numbers that say how close
// the app runs to Spotify's quota. (Noise pass, 2026-11-30: the live-call
// latency and the "what came back" bars left; a quota refusal is raised by
// "Needs a look", and every other outcome sat at zero.)

const ORDER: BookSearchOutcome[] = ["results", "repeat-cap", "budget", "failed", "quota"];

export default function Searches({ s }: { s: BookSummary }) {
  const q = s.searches;
  const counted = ORDER.reduce((a, k) => a + q.outcomes[k], 0);
  const hit = counted ? q.cached / counted : null;
  return (
    <section className="rd-sheet rs" aria-labelledby="rs-title">
      <h2 className="rd-panel-title" id="rs-title">
        Searches
      </h2>
      <div className="rs-hero">
        <p className="rd-kpi-value">
          {fmtPct(hit)}
          <span className="rd-kpi-unit">from cache</span>
        </p>
        <p className="rd-kpi-sub">
          {q.cached} of {counted} searches answered by the server’s cache, costing no Spotify quota.
        </p>
      </div>
      <dl className="rs-facts">
        <div>
          <dt>Per run</dt>
          <dd>
            {q.perRun.p50 ?? "—"} <span className="rd-dim">median</span>
          </dd>
          <dd className="rx-fact-sub">
            {q.perRun.n >= 20 ? `p95 ${q.perRun.p95?.toFixed(0)} · ` : ""}max {q.perRun.max ?? "—"} · n = {q.perRun.n} ended runs, stopped ones and those that asked none included
          </dd>
        </div>
      </dl>
    </section>
  );
}
