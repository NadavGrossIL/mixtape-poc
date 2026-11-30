import type { BookSummary } from "../types.ts";
import { ago, causeOf, fmtPct, plural } from "../runsData.ts";

// What broke: failed runs by cause, each with its one-line reason; then the
// runs that ended early for reasons that are not a failure of the service
// (the visitor stopped it), and the requests the daily caps refused before
// a run began — those cost nothing, and are demand, not breakage. Each
// cause is its one sentence, never its code (Stage 3, item 16); the short
// column words would only say it twice.

export default function Failures({ s, now }: { s: BookSummary; now: number }) {
  const finished = s.done + s.failed;
  const maxN = Math.max(1, ...s.failures.map((f) => f.n));
  const refused = s.refusals.reduce((a, r) => a + r.n, 0);
  return (
    <section className="rd-sheet rf" aria-labelledby="rf-title">
      <div className="rd-panel-head">
        <div>
          <h2 className="rd-panel-title" id="rf-title">
            Failures
          </h2>
          <p className="rd-panel-sub">
            {s.failed
              ? `${plural(s.failed, "run")} of ${finished} finished failed (${fmtPct(finished ? s.failed / finished : null, 1)}).`
              : finished
                ? `None of ${finished} finished runs failed.`
                : "No finished runs in this window."}
          </p>
        </div>
      </div>
      {s.failures.length ? (
        <ul className="rf-list">
          {s.failures.map((f) => (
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

      <h3 className="rd-sub-title">Ended early</h3>
      <p className="rf-plain">
        {s.stopped
          ? `${plural(s.stopped, "run")} stopped by the visitor: ${fmtPct(s.stopRate, 1)} of runs that ended. Not counted as failures.`
          : "No visitor stopped a run."}
      </p>

      <h3 className="rd-sub-title">Refused before starting</h3>
      {refused ? (
        <ul className="rf-refused">
          {s.refusals.map((r) => (
            <li key={r.code}>
              <span className="rf-n">{r.n}</span>
              <span className="rf-cause">{causeOf(r.code)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="rf-plain">No requests were turned away by the daily caps.</p>
      )}
      {refused ? <p className="rd-panel-foot">Refusals cost nothing: no model call, no search.</p> : null}
    </section>
  );
}
