import type { BookRun, RunsSnapshot } from "../types.ts";
import {
  OUTCOME_LABEL,
  STATUS_LABEL,
  causeOf,
  clock,
  elapsedOf,
  fmtMs,
  fmtSec,
  fmtTokens,
  fmtUsd,
  niceTicks,
  partsOf,
  plural,
  runCost,
  searchSlots,
  tickLabel,
} from "../runsData.ts";

// One run, opened: its own trace on its own clock (three lanes: the model,
// the two search slots, the check), what broke if anything did, and the
// rounds and searches as tables. Built from the runs book's record, in the
// waterfall's marks, so the two read as the same picture at two zooms.

const pct = (x: number) => `${(Math.max(0, Math.min(1, x)) * 100).toFixed(3)}%`;

function Trace({ r, now }: { r: BookRun; now: number }) {
  const total = elapsedOf(r, now);
  const live = r.status === "running";
  const since = now - r.startedAt;
  const { domain, ticks } = niceTicks(total);
  const x = (ms: number) => ms / domain;
  const slots = searchSlots(r.searches);
  return (
    <figure className="rx-trace" aria-hidden="true">
      <div className="rx-lane">
        <span className="rx-lane-label">Thinking</span>
        <span className="rx-lane-plot">
          {r.calls.map((c) => {
            const ms = c.ms ?? Math.max(0, (live ? since : total) - c.at);
            return (
              <span
                key={c.n}
                className="rw-call rx-call"
                data-open={(c.ms === undefined && live) || undefined}
                data-cut={(c.ms === undefined && r.status === "stopped") || undefined}
                data-failed={c.failed || (c.ms === undefined && !live && r.status !== "stopped") || undefined}
                style={{ left: pct(x(c.at)), width: pct(x(ms)) }}
              >
                {x(ms) * 360 > 18 ? <span className="rx-call-n">{c.n}</span> : null}
              </span>
            );
          })}
        </span>
      </div>
      <div className="rx-lane rx-lane-search">
        <span className="rx-lane-label">Search</span>
        <span className="rx-lane-plot">
          {slots.map(({ s, slot }) => (
            <span
              key={s.id}
              className="rw-search rx-search"
              data-cached={s.cached || undefined}
              data-refused={s.outcome && s.outcome !== "results" ? true : undefined}
              style={{
                left: pct(x(s.at)),
                width: pct(x(s.ms ?? (live ? since - s.at : 0))),
                top: slot ? "11px" : "1px",
              }}
            />
          ))}
        </span>
      </div>
      <div className="rx-lane">
        <span className="rx-lane-label">Check</span>
        <span className="rx-lane-plot">
          {r.checkAt !== undefined ? (
            <span
              className="rw-check rx-check"
              style={{ left: pct(x(r.checkAt)), width: pct(x(r.checkMs ?? Math.max(0, since - r.checkAt))) }}
            />
          ) : null}
        </span>
      </div>
      <div className="rx-axis">
        <span className="rx-lane-label" />
        <span className="rx-axis-ticks">
          {ticks.map((t, i) => (
            <span key={t} className="rw-tick" style={{ left: pct(x(t)) }}>
              {tickLabel(t)}
              {i === ticks.length - 1 ? " s" : ""}
            </span>
          ))}
        </span>
      </div>
    </figure>
  );
}

export default function RunDetail({
  run,
  fallback,
  now,
  snap,
  onClose,
}: {
  run: BookRun | null;
  fallback: BookRun | null;
  now: number;
  snap: RunsSnapshot;
  onClose: () => void;
}) {
  const r = run ?? fallback;
  if (!r) {
    return (
      <aside className="rd-sheet rx" aria-label="Run detail">
        <p className="rx-empty">Select a run to open its trace.</p>
      </aside>
    );
  }
  const p = partsOf(r, now);
  const total = elapsedOf(r, now);
  const cost = runCost(r, snap.price);
  const cached = r.searches.filter((s) => s.cached).length;
  const failed = r.status === "failed" || r.status === "interrupted";

  return (
    <aside className="rd-sheet rx" aria-labelledby="rx-title">
      <div className="rx-head">
        <div>
          <p className="rx-eyebrow">{run ? "Selected run" : "Latest finished · select a row for another"}</p>
          <h2 className="rx-title" id="rx-title">
            <span className="rw-glyph" data-status={r.status} aria-hidden="true" />
            {r.kind === "new" ? "New mixtape" : "Refine"} · {STATUS_LABEL[r.status]}
          </h2>
          <p className="rx-meta">
            Started {clock(r.startedAt)} · {fmtSec(total)}
            {r.status === "running" ? " so far" : ""}
          </p>
        </div>
        {run ? (
          <button type="button" className="rx-close" onClick={onClose} aria-label="Close the selected run">
            ✕
          </button>
        ) : null}
      </div>

      <blockquote className="rx-prompt">{r.prompt || "(no prompt)"}</blockquote>

      {failed ? (
        <div className="rx-cause" role="note">
          <p className="rx-cause-code">
            ✕ {r.code ?? "failed"}
            {r.phase ? <span> · during the {r.phase === "curate" ? "curator's rounds" : r.phase}</span> : null}
          </p>
          <p>{causeOf(r.code ?? "failed")}</p>
        </div>
      ) : null}
      {r.status === "stopped" ? (
        <div className="rx-cause" role="note">
          <p className="rx-cause-code">■ stopped</p>
          <p>The visitor left or pressed stop; the paid work was cut off with them.</p>
        </div>
      ) : null}

      <Trace r={r} now={now} />

      <dl className="rx-facts">
        <div>
          <dt>Thinking</dt>
          <dd>{fmtSec(p.modelMs)}</dd>
          <dd className="rx-fact-sub">{plural(r.calls.length, "round")}</dd>
        </div>
        <div>
          <dt>Searches</dt>
          <dd>{fmtSec(p.searchMs)}</dd>
          <dd className="rx-fact-sub">
            {/* header and rows agree (panel round 4): the listed rows are
                what the counts describe; any asked past the kept list said */}
            {r.searchCount > r.searches.length
              ? `${r.searchCount} asked · ${r.searches.length} listed, ${cached} of them cached`
              : `${r.searches.length} asked · ${cached} cached`}
          </dd>
        </div>
        <div>
          <dt>Check</dt>
          <dd>{r.checked ? fmtSec(p.checkMs) : "—"}</dd>
          <dd className="rx-fact-sub">
            {r.checked ? `${r.verified} of ${r.checked} found` : `${r.written} written`}
          </dd>
        </div>
        <div>
          <dt>Cost</dt>
          <dd>{cost === null ? "—" : `${fmtUsd(cost)}`}</dd>
          <dd className="rx-fact-sub">
            {r.tokensIn !== undefined ? `est. · ${fmtTokens(r.tokensIn)} in, ${fmtTokens(r.tokensOut)} out` : r.status === "running" ? "no tokens yet" : "no token count"}
          </dd>
        </div>
      </dl>

      {r.calls.length ? (
        <table className="rx-table">
          <caption className="rx-cap">Thinking rounds</caption>
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col" className="rd-num">
                Left at
              </th>
              <th scope="col" className="rd-num">
                Took
              </th>
              <th scope="col" className="rx-pad">
                Answer
              </th>
            </tr>
          </thead>
          <tbody>
            {r.calls.map((c) => (
              <tr key={c.n}>
                <td>{c.n}</td>
                <td className="rd-num">{fmtSec(c.at)}</td>
                <td className="rd-num">{c.ms === undefined ? (r.status === "running" ? "running" : "no answer") : fmtSec(c.ms)}</td>
                <td className="rx-pad">
                  {c.failed
                    ? "threw"
                    : c.committed
                      ? "wrote the card"
                      : c.searches
                        ? `asked ${plural(c.searches, "search", "searches")}`
                        : c.ms === undefined
                          ? "—"
                          : "no tool call"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}

      {r.searches.length ? (
        <div className="rx-scroll" tabIndex={0} role="region" aria-label="Searches">
          <table className="rx-table">
            <caption className="rx-cap">
              Searches
              {r.searchCount > r.searches.length
                ? ` — ${r.searches.length} of ${r.searchCount} listed; the other ${r.searchCount - r.searches.length} were asked but not kept`
                : ""}
            </caption>
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">Query</th>
                <th scope="col" className="rd-num">
                  Wait
                </th>
                <th scope="col" className="rd-num">
                  Call
                </th>
                <th scope="col" className="rx-pad">
                  Result
                </th>
              </tr>
            </thead>
            <tbody>
              {r.searches.map((s) => (
                <tr key={s.id}>
                  <td>{s.id}</td>
                  <td className="rx-q">{s.query}</td>
                  <td className="rd-num">{fmtMs(s.waitMs)}</td>
                  <td className="rd-num">{s.cached ? "cache" : fmtMs(s.callMs)}</td>
                  <td className="rx-pad">
                    {s.outcome === undefined
                      ? "waiting"
                      : s.outcome === "results"
                        ? `${s.count ?? 0} rows`
                        : (OUTCOME_LABEL[s.outcome] ?? s.outcome)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </aside>
  );
}
