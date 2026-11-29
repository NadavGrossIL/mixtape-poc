import type { BookSummary, RunsKindFilter, RunsSnapshot, RunsWindow } from "../types.ts";
import { clock, fmtSec, niceTicks, percentile, tickLabel, windowStartOf } from "../runsData.ts";

// Where the time goes: every card in the window as one dot per part — model,
// Spotify search, the check, the rest — on one shared seconds axis. The
// parts partition each run's wall clock (runsBook.ts splitOf), so the four
// dots of a run add up to its duration. The picture's point is the gap: the
// model's dots spread across tens of seconds while Spotify's pile up near
// zero, and the outliers are whatever sits far right of its row.

type Part = "modelMs" | "searchMs" | "checkMs" | "otherMs";
const PARTS: { key: Part; label: string; note: string }[] = [
  { key: "modelMs", label: "Thinking", note: "every model call" },
  { key: "searchMs", label: "Spotify search", note: "searches, overlap counted once" },
  { key: "checkMs", label: "Check", note: "each new song checked on Spotify" },
  { key: "otherMs", label: "Other", note: "seed read, parsing, the stream" },
];

// a stable vertical jitter per run, so dots don't redraw in new places
function jitter(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return ((h >>> 0) % 1000) / 1000;
}

export default function TimeSplit({
  points,
  window: win,
  kind,
  now,
  s,
  openable,
  onSelect,
}: {
  points: RunsSnapshot["points"];
  window: RunsWindow;
  kind: RunsKindFilter;
  now: number;
  s: BookSummary;
  openable: Set<string>;
  onSelect: (id: string) => void;
}) {
  const since = windowStartOf(win, now);
  const runs = points.filter(
    (p) => p.status === "done" && p.split && p.startedAt >= since && (kind === "all" || p.kind === kind)
  );
  const med = (k: Part) => percentile(runs.map((p) => p.split![k]), 0.5);
  const p95 = (k: Part) => percentile(runs.map((p) => p.split![k]), 0.95);
  // The axis ends where the data does (each part's p95, nice-rounded); one
  // outlier no longer stretches it, its dot sits at the edge instead.
  const max = Math.max(0, ...PARTS.map((x) => p95(x.key) ?? 0));
  const { domain, ticks } = niceTicks(max);

  return (
    <section className="rd-sheet rt" aria-labelledby="rt-title">
      <div className="rd-panel-head">
        <div>
          <h2 className="rd-panel-title" id="rt-title">
            Where the time goes
          </h2>
          <p className="rd-panel-sub">
            Each dot is one card’s time in that part; a run’s four dots add up to its total. Bar: median.
          </p>
        </div>
      </div>
      {runs.length === 0 ? (
        <p className="rw-none">No finished cards in this window yet.</p>
      ) : (
        <>
          <div className="rt-plot" aria-hidden="true">
            <div className="rt-row rt-headrow">
              <span />
              <span />
              <span className="rt-val rt-unit">median</span>
            </div>
            {PARTS.map((part) => {
              const m = med(part.key);
              return (
                <div className="rt-row" key={part.key}>
                  <span className="rt-label">{part.label}</span>
                  <span className="rt-track">
                    {runs.map((p) => (
                      <span
                        key={p.id}
                        className="rt-dot"
                        data-part={part.key}
                        style={{
                          left: `${Math.min(1, p.split![part.key] / domain) * 100}%`,
                          top: `${18 + jitter(p.id) * 64}%`,
                        }}
                      />
                    ))}
                    {m !== null ? <span className="rt-med" style={{ left: `${(m / domain) * 100}%` }} /> : null}
                  </span>
                  <span className="rt-val">{fmtSec(m)}</span>
                </div>
              );
            })}
            <div className="rt-row rt-axis">
              <span className="rt-label" />
              <span className="rt-track rt-ticks">
                {ticks.map((t) => (
                  <span key={t} className="rw-tick" style={{ left: `${(t / domain) * 100}%` }}>
                    {tickLabel(t)}
                  </span>
                ))}
              </span>
              <span className="rt-val rt-unit">s</span>
            </div>
          </div>
          <h3 className="rd-sub-title">Slowest cards</h3>
          <ol className="rt-slow">
            {[...runs]
              .sort((a, b) => (b.durationMs ?? 0) - (a.durationMs ?? 0))
              .slice(0, 5)
              .map((p) => {
                const sp = p.split!;
                const tot = p.durationMs ?? 1;
                const longest = runs.reduce((m, q) => Math.max(m, q.durationMs ?? 0), 1);
                const seg = (ms: number) => `${(ms / longest) * 100}%`;
                const label = `${p.kind === "new" ? "New" : "Refine"} at ${clock(p.startedAt)}: ${fmtSec(tot)}, thinking ${fmtSec(sp.modelMs)}, search ${fmtSec(sp.searchMs)}, check ${fmtSec(sp.checkMs)}, other ${fmtSec(sp.otherMs)}`;
                return (
                  <li key={p.id}>
                    <button
                      type="button"
                      className="rt-slow-row"
                      onClick={() => onSelect(p.id)}
                      disabled={!openable.has(p.id)}
                      aria-label={`${label}. Open this run.`}
                    >
                      <span className="rt-slow-when">
                        {p.kind === "new" ? "New" : "Refine"} {clock(p.startedAt)}
                      </span>
                      <span className="rt-slow-bar" aria-hidden="true">
                        <span className="rt-seg" data-part="modelMs" style={{ width: seg(sp.modelMs) }} />
                        <span className="rt-seg" data-part="searchMs" style={{ width: seg(sp.searchMs) }} />
                        <span className="rt-seg" data-part="checkMs" style={{ width: seg(sp.checkMs) }} />
                        <span className="rt-seg" data-part="otherMs" style={{ width: seg(sp.otherMs) }} />
                      </span>
                      <span className="rt-val">{fmtSec(tot)}</span>
                    </button>
                  </li>
                );
              })}
          </ol>
          <p className="rd-panel-foot">
            <span className="rt-key" data-part="modelMs" /> thinking <span className="rt-key" data-part="searchMs" /> search{" "}
            <span className="rt-key" data-part="checkMs" /> check <span className="rt-key" data-part="otherMs" /> other ·
            n = {runs.length} cards. Thinking is {s.modelShare === null ? "—" : `${Math.round(s.modelShare * 100)}%`} of
            a run’s time at the median.
          </p>
          <div className="vh">
          <table>
            <caption>Time per part, {runs.length} cards</caption>
            <thead>
              <tr>
                <th scope="col">Part</th>
                <th scope="col">Median</th>
                <th scope="col">p95</th>
                <th scope="col">What it covers</th>
              </tr>
            </thead>
            <tbody>
              {PARTS.map((part) => (
                <tr key={part.key}>
                  <th scope="row">{part.label}</th>
                  <td>{fmtSec(med(part.key))}</td>
                  <td>{fmtSec(p95(part.key))}</td>
                  <td>{part.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </>
      )}
    </section>
  );
}
