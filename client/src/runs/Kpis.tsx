import type { BookSummary, RunsKindFilter, RunsSnapshot } from "../types.ts";
import { isPartial, AXIS_MS, bucketLabel, clock, fmtPct, fmtSec, fmtTokens, fmtUsd, plural, xOf } from "../runsData.ts";

// The header row: five numbers for the chosen window, each with its unit,
// the n it rests on, and a small picture where the shape adds meaning.
// A sample under SMALL_N says so; a p95 under P95_N is shown as the max,
// because the 95th percentile of twelve runs is just the slowest one.

const SMALL_N = 10;
const P95_N = 20;

function N({ n, of }: { n: number; of: string }) {
  return (
    <p className="rd-kpi-n">
      n = {n} {of}
      {n > 0 && n < SMALL_N ? <span className="rd-small-n"> · small sample</span> : null}
    </p>
  );
}

function Tile({ label, children, id }: { label: string; children: React.ReactNode; id: string }) {
  return (
    <section className="rd-kpi rd-sheet" aria-labelledby={id}>
      <h2 className="rd-kpi-label" id={id}>
        {label}
      </h2>
      {children}
    </section>
  );
}

// runs per bucket, a bar each; failed runs hatched at the base of the bar
function Buckets({ s }: { s: BookSummary }) {
  const tot = (b: BookSummary["buckets"][number]) => b.done + b.failed + b.stopped + b.running;
  const max = Math.max(1, ...s.buckets.map(tot));
  const first = s.buckets[0];
  return (
    <figure className="rd-spark" aria-hidden="true">
      <div className="rd-spark-bars">
        {s.buckets.map((b) => (
          <span className="rd-spark-col" key={b.at}>
            <span className="rd-spark-bar" style={{ height: `${(tot(b) / max) * 100}%` }}>
              {b.failed ? <span className="rd-spark-fail" style={{ height: `${(b.failed / tot(b)) * 100}%` }} /> : null}
            </span>
          </span>
        ))}
      </div>
      <figcaption>
        <span className="rd-spark-axis">
          <span>{first ? clock(first.at) : ""}</span>
          <span>now</span>
        </span>
        <span className="rd-spark-key">
          Runs per {bucketLabel(s.bucketMs)} · <span className="rd-key-fail" /> failed
        </span>
      </figcaption>
    </figure>
  );
}

export default function Kpis({ s, snap, kind }: { s: BookSummary; snap: RunsSnapshot; kind: RunsKindFilter }) {
  const finished = s.done + s.failed;
  const ttc = s.timeToCard;
  const usesMax = ttc.n < P95_N;
  const upper = usesMax ? ttc.max : ttc.p95;
  const doneTimes = snap.points
    .filter((p) => p.status === "done" && p.startedAt >= s.from && p.durationMs !== null && (kind === "all" || p.kind === kind))
    .map((p) => p.durationMs!);
  // cards Spotify found only part of (panel round 4): counted, never the
  // same as a full card; from the kept runs in this window
  const partial = snap.recent.filter(
    (r) => r.startedAt >= s.from && (kind === "all" || r.kind === kind) && isPartial(r)
  ).length;
  const modelP50 = s.model.p50;
  const spotP50 = s.spotify.p50;
  const price = snap.price;

  return (
    <div className="rd-kpis">
      <Tile label="Runs" id="rd-k-runs">
        <p className="rd-kpi-value">
          {s.started}
          <span className="rd-kpi-unit">started</span>
        </p>
        <p className="rd-kpi-sub">
          {s.running ? `${s.running} running now · ` : ""}
          {s.done} cards{partial ? ` (${partial} partial)` : ""}, {s.failed} failed, {s.stopped} stopped
        </p>
        {s.started ? <Buckets s={s} /> : null}
        <p className="vh">
          Runs per {bucketLabel(s.bucketMs)}:{" "}
          {s.buckets.map((b) => `${clock(b.at)} ${b.done + b.failed + b.stopped + b.running} (${b.failed} failed)`).join("; ")}
        </p>
      </Tile>

      <Tile label="Success rate" id="rd-k-success">
        <p className="rd-kpi-value">
          {s.successRate === null ? "—" : fmtPct(s.successRate)}
          <span className="rd-kpi-unit">returned a card</span>
        </p>
        {/* the second rate, from the same rows (panel round 5): a partial
            card is a card, not a full one */}
        <p className="rd-kpi-second">
          <strong>{finished ? fmtPct((s.done - partial) / finished) : "—"}</strong> full cards (every song found)
        </p>
        {finished ? (
          <div className="rd-meter" aria-hidden="true">
            <span className="rd-meter-ok" style={{ width: `${(s.done / finished) * 100}%` }} />
            <span className="rd-meter-fail" style={{ width: `${(s.failed / finished) * 100}%` }} />
          </div>
        ) : null}
        <p className="rd-kpi-sub">
          {s.done} of {finished} finished runs{partial ? `, ${partial} of them partial (◐)` : ""}.{" "}
          {s.stopped ? `${plural(s.stopped, "run")} the visitor stopped not counted.` : "None stopped early."}
        </p>
        {/* one count named one way (panel round 5): "finished" here leaves
            out the visitor's stops; the Searches panel counts them in */}
        <N n={finished} of={s.stopped ? `finished, not counting ${s.stopped} stopped` : "finished"} />
      </Tile>

      <Tile label="Time to card" id="rd-k-ttc">
        <p className="rd-kpi-value">
          {fmtSec(ttc.p50)}
          <span className="rd-kpi-unit">median</span>
        </p>
        <p className="rd-kpi-sub">
          {usesMax ? "slowest" : "p95"} <strong>{fmtSec(upper)}</strong>
          {!usesMax && ttc.max !== null ? <> · slowest {fmtSec(ttc.max)}</> : null}
        </p>
        {doneTimes.length ? (
          <figure className="rd-strip" aria-hidden="true">
            <div className="rd-strip-track">
              {doneTimes.map((ms, i) => (
                <span key={i} className="rd-strip-dot" style={{ left: `${xOf(ms) * 100}%` }} data-over={ms > AXIS_MS || undefined} />
              ))}
              {ttc.p50 !== null ? <span className="rd-strip-med" style={{ left: `${xOf(ttc.p50) * 100}%` }} /> : null}
            </div>
            <figcaption className="rd-strip-axis">
              <span>0</span>
              <span>30</span>
              <span>60 s+</span>
            </figcaption>
          </figure>
        ) : null}
        <N n={ttc.n} of="cards · a dot each" />
      </Tile>

      <Tile label="Thinking vs Spotify" id="rd-k-split">
        <div className="rd-kpi-pair">
          <p className="rd-kpi-value">
            {fmtSec(modelP50)}
            <span className="rd-kpi-unit">thinking</span>
          </p>
          <p className="rd-kpi-value rd-kpi-value-2">
            {fmtSec(spotP50)}
            <span className="rd-kpi-unit">Spotify</span>
          </p>
        </div>
        {modelP50 !== null && spotP50 !== null ? (
          <div className="rd-meter rd-meter-split" aria-hidden="true">
            <span className="rd-meter-ok" style={{ width: `${(modelP50 / (modelP50 + spotP50)) * 100}%` }} />
            <span className="rd-meter-spot" style={{ width: `${(spotP50 / (modelP50 + spotP50)) * 100}%` }} />
          </div>
        ) : null}
        <p className="rd-kpi-sub">
          Median per card. Thinking is {fmtPct(s.modelShare)} of a run’s wall clock; Spotify is searches plus the
          final check.
        </p>
        <N n={s.model.n} of="cards" />
      </Tile>

      <Tile label="Cost per run" id="rd-k-cost">
        <p className="rd-kpi-value">
          {fmtUsd(s.cost.p50)}
          <span className="rd-kpi-unit">est., median</span>
        </p>
        <p className="rd-kpi-sub">
          {s.cost.total !== null ? (
            <>
              {fmtUsd(s.cost.total)} in all · {fmtTokens(s.cost.tokensInP50)} in, {fmtTokens(s.cost.tokensOutP50)} out
              tokens a run
            </>
          ) : (
            "No token counts in this window."
          )}
        </p>
        <p className="rd-kpi-note">
          {price
            ? `${snap.model} list price, $${price.inputPerMTok} in / $${price.outputPerMTok} out per million tokens; cached input priced in full, so an upper bound.`
            : `No list price on file for ${snap.model}, so no estimate.`}
        </p>
        <N n={s.cost.n} of="with tokens" />
      </Tile>
    </div>
  );
}
