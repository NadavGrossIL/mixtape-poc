import type { BookSummary, RunsKindFilter, RunsSnapshot } from "../types.ts";
import { isPartial, AXIS_MS, bucketLabel, clock, costPoints, fmtPct, fmtSec, fmtTokens, fmtUsd, fullCardRate, plural, xOf } from "../runsData.ts";

// The header row: four numbers for the chosen window. Each tile is a label,
// one big number and ONE short line (the n it rests on and a few words);
// the explanation lives in the tile's title (edit pass, 2026-11-30: every
// tile carried a paragraph of fine print, and the "Thinking vs Spotify"
// tile repeated "Where the time goes"). A sample under SMALL_N says so; a
// p95 under P95_N is shown as the max, because the 95th percentile of twelve
// runs is just the slowest one.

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

function Tile({ label, children, id, title }: { label: string; children: React.ReactNode; id: string; title: string }) {
  return (
    <section className="rd-kpi rd-sheet" aria-labelledby={id} title={title}>
      <h2 className="rd-kpi-label" id={id}>
        {label}
      </h2>
      {children}
      <p className="vh">{title}</p>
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
  // the headline: full cards, from the kept runs (numerator and denominator)
  const full = fullCardRate(snap.recent, s.from, kind);
  const price = snap.price;
  // one dot per kept run's estimate (Stage 3, item 16: the tile's empty half
  // gets a true picture from data already loaded, not a new number)
  const cost = costPoints(snap.recent, s.from, kind, price);

  const runsTitle =
    `${s.started} runs started in this window: ${s.running} running now, ${s.done} cards` +
    `${partial ? ` (${partial} partial)` : ""}, ${s.failed} failed, ${s.stopped} stopped by the visitor. ` +
    `Bars: runs per ${bucketLabel(s.bucketMs)}, failed runs in terracotta at the base.`;
  const successTitle =
    `Full cards: runs where Spotify found every song, out of ${plural(full.n, "finished run")} kept in full. ` +
    `Returned a card: ${s.done} of ${finished} finished runs returned a card${partial ? `, ${partial} of them partial` : ""}. ` +
    `${s.stopped ? `${plural(s.stopped, "run")} the visitor stopped are not counted.` : "None stopped early."}`;
  const ttcTitle =
    `Median time from start to card, over ${plural(ttc.n, "card")}. ${usesMax ? "Slowest" : "p95"} ${fmtSec(upper)}` +
    `${!usesMax && ttc.max !== null ? `, slowest ${fmtSec(ttc.max)}` : ""}. A dot per card on a 0–60 s strip; the tick is the median.`;
  const costTitle =
    (s.cost.total !== null
      ? `${fmtUsd(s.cost.total)} in all; a run is ${fmtTokens(s.cost.tokensInP50)} tokens in, ${fmtTokens(s.cost.tokensOutP50)} out at the median. `
      : "No token counts in this window. ") +
    (price
      ? `${snap.model} list price, $${price.inputPerMTok} in / $${price.outputPerMTok} out per million tokens; cached input priced in full, so an upper bound.`
      : `No list price on file for ${snap.model}, so no estimate.`) +
    (cost.costs.length
      ? ` Dots: each of the ${plural(cost.costs.length, "kept run")} with a token count, on $0 to ${fmtUsd(cost.max)}; the tick is their median.`
      : "");

  return (
    <div className="rd-kpis">
      <Tile label="Runs" id="rd-k-runs" title={runsTitle}>
        <p className="rd-kpi-value">
          {s.started}
          <span className="rd-kpi-unit">started</span>
        </p>
        {s.started ? <Buckets s={s} /> : null}
        <p className="vh">
          Runs per {bucketLabel(s.bucketMs)}:{" "}
          {s.buckets.map((b) => `${clock(b.at)} ${b.done + b.failed + b.stopped + b.running} (${b.failed} failed)`).join("; ")}
        </p>
        <p className="rd-kpi-n">
          {s.done} cards · {s.failed} failed · {s.stopped} stopped
        </p>
      </Tile>

      {/* the honest number leads (edit pass): a partial card is a card, not
          a full one, so "returned a card" is the secondary line */}
      <Tile label="Success rate" id="rd-k-success" title={successTitle}>
        <p className="rd-kpi-value">
          {fmtPct(full.rate)}
          <span className="rd-kpi-unit">full cards</span>
        </p>
        <p className="rd-kpi-second">
          <strong>{fmtPct(s.successRate)}</strong> returned a card
        </p>
        {finished ? (
          <div className="rd-meter" aria-hidden="true">
            <span className="rd-meter-ok" style={{ width: `${(Math.max(0, s.done - partial) / finished) * 100}%` }} />
            {partial ? (
              <span className="rd-meter-part" style={{ width: `${(Math.min(partial, s.done) / finished) * 100}%` }} />
            ) : null}
            <span className="rd-meter-fail" style={{ width: `${(s.failed / finished) * 100}%` }} />
          </div>
        ) : null}
        <N n={full.n} of="finished" />
      </Tile>

      <Tile label="Time to card" id="rd-k-ttc" title={ttcTitle}>
        <p className="rd-kpi-value">
          {fmtSec(ttc.p50)}
          <span className="rd-kpi-unit">median</span>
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
        <N n={ttc.n} of={`cards · ${usesMax ? "max" : "p95"} ${fmtSec(upper)}`} />
      </Tile>

      <Tile label="Cost per run" id="rd-k-cost" title={costTitle}>
        <p className="rd-kpi-value">
          {fmtUsd(s.cost.p50)}
          <span className="rd-kpi-unit">est., median</span>
        </p>
        {cost.costs.length ? (
          <figure className="rd-strip" aria-hidden="true">
            <div className="rd-strip-track">
              {cost.costs.map((c, i) => (
                <span key={i} className="rd-strip-dot" style={{ left: `${(c / cost.max) * 100}%` }} />
              ))}
              {cost.median !== null ? <span className="rd-strip-med" style={{ left: `${(cost.median / cost.max) * 100}%` }} /> : null}
            </div>
            <figcaption className="rd-strip-axis">
              <span>$0</span>
              <span>{cost.costs.length === s.cost.n ? "" : `${plural(cost.costs.length, "dot")}, kept runs`}</span>
              <span>{fmtUsd(cost.max)}</span>
            </figcaption>
          </figure>
        ) : null}
        <N n={s.cost.n} of={s.cost.total !== null ? `runs · ${fmtUsd(s.cost.total)} in all` : "runs"} />
      </Tile>
    </div>
  );
}
