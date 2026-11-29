import type { BookSearchOutcome, BookSummary } from "../types.ts";
import { OUTCOME_LABEL, fmtMs, fmtPct } from "../runsData.ts";

// Spotify searches across the window: how many the cache answered (no quota
// spent), how many a run asks for, and what came back. The refusals are the
// server's own guards — the repeat limit and the per-request allowance
// (searchBudget.ts) — and the quota breaker.

const ORDER: BookSearchOutcome[] = ["results", "repeat-cap", "budget", "failed", "quota"];

export default function Searches({ s }: { s: BookSummary }) {
  const q = s.searches;
  const counted = ORDER.reduce((a, k) => a + q.outcomes[k], 0);
  const hit = counted ? q.cached / counted : null;
  const max = Math.max(1, ...ORDER.map((k) => q.outcomes[k]));
  return (
    <section className="rd-sheet rs" aria-labelledby="rs-title">
      <div className="rd-panel-head">
        <div>
          <h2 className="rd-panel-title" id="rs-title">
            Searches
          </h2>
          {/* the two run counts in words (panel round 4: "45 runs" beside
              "n = 46" read as a mistake): the header counts every run that
              asked at least one search, running ones too; "per run" counts
              every finished run, those that asked none included */}
          <p className="rd-panel-sub">
            {q.total} Spotify searches, asked by the {q.runs} runs that searched at all (running ones included).
          </p>
        </div>
      </div>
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
        <div>
          <dt>Live call</dt>
          <dd>
            {fmtMs(q.liveCall.p50)} <span className="rd-dim">median</span>
          </dd>
          <dd className="rx-fact-sub">p95 {fmtMs(q.liveCall.p95)} · n = {q.liveCall.n}</dd>
        </div>
      </dl>
      <h3 className="rd-sub-title">What came back</h3>
      <ul className="rs-outcomes">
        {ORDER.map((k) => (
          <li key={k} data-zero={q.outcomes[k] === 0 || undefined}>
            <span className="rs-label">{OUTCOME_LABEL[k]}</span>
            <span className="rf-bar" aria-hidden="true">
              <span style={{ width: `${(q.outcomes[k] / max) * 100}%` }} data-kind={k} />
            </span>
            <span className="rf-n">{q.outcomes[k]}</span>
          </li>
        ))}
      </ul>
      {q.total > counted ? (
        <p className="rd-panel-foot">
          {q.total - counted} more were still waiting, or beyond the 40 searches kept per run; they count in the total
          only.
        </p>
      ) : null}
    </section>
  );
}
