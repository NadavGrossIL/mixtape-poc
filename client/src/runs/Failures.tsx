import type { BookSummary } from "../types.ts";
import { ago, causeOf } from "../runsData.ts";

// What broke, below the bar of "Needs a look": failed runs by cause, each
// with its one-line reason, minus the causes the verdict already raised (it
// says them with a control to show the runs; saying them twice was noise).
// Then the requests the daily caps refused before a run began: demand, not
// breakage, and the one place the page shows it. The visitor's own stops
// are the fleet's Stopped chip, not repeated here.

export default function Failures({ s, now, raised }: { s: BookSummary; now: number; raised: string[] }) {
  const rest = s.failures.filter((f) => !raised.includes(f.code));
  const maxN = Math.max(1, ...rest.map((f) => f.n));
  const refused = s.refusals.reduce((a, r) => a + r.n, 0);
  if (!rest.length && !refused) return null;
  return (
    <section className="rd-sheet rf" aria-labelledby="rf-title">
      <h2 className="rd-panel-title" id="rf-title">
        {rest.length ? (raised.length ? "Other failures" : "Failures") : "Refused by the daily caps"}
      </h2>
      {rest.length ? (
        <ul className="rf-list">
          {rest.map((f) => (
            <li key={f.code} className="rf-item">
              <div className="rf-line">
                <span className="rf-code">{causeOf(f.code)}</span>
                <span className="rf-bar" aria-hidden="true">
                  <span style={{ width: `${(f.n / maxN) * 100}%` }} />
                </span>
                <span className="rf-n">{f.n}</span>
              </div>
              <p className="rf-cause rd-dim">Last {ago(now - f.lastAt)}.</p>
            </li>
          ))}
        </ul>
      ) : null}

      {refused ? (
        <>
          {rest.length ? <h3 className="rd-sub-title">Refused by the daily caps</h3> : null}
          <ul className="rf-refused">
            {s.refusals.map((r) => (
              <li key={r.code}>
                <span className="rf-n">{r.n}</span>
                <span className="rf-cause">{causeOf(r.code)}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}
