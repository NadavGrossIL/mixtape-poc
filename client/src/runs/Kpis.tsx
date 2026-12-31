import type { BookSummary, RunsKindFilter, RunsSnapshot } from "../types.ts";
import { isPartial, fmtPct, fmtSec, fmtTokens, fmtUsd, fullCardRate, plural } from "../runsData.ts";

// The header row: three numbers for the chosen window (noise pass,
// 2026-11-30: the Runs tile left, its counts were the fleet's filter chips
// again and its runs-per-hour bars said nothing to act on; the meter and the
// dot strips drew the numbers beside them a second time). Each tile is a label,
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

export default function Kpis({ s, snap, kind }: { s: BookSummary; snap: RunsSnapshot; kind: RunsKindFilter }) {
  const finished = s.done + s.failed;
  const ttc = s.timeToCard;
  const usesMax = ttc.n < P95_N;
  const upper = usesMax ? ttc.max : ttc.p95;
  // cards Spotify found only part of (panel round 4): counted, never the
  // same as a full card; from the kept runs in this window
  const partial = snap.recent.filter(
    (r) => r.startedAt >= s.from && (kind === "all" || r.kind === kind) && isPartial(r)
  ).length;
  // the headline: full cards, from the kept runs (numerator and denominator)
  const full = fullCardRate(snap.recent, s.from, kind);
  const price = snap.price;
  const successTitle =
    `Full cards: runs where Spotify found every song, out of ${plural(full.n, "finished run")} kept in full. ` +
    `Returned a card: ${s.done} of ${finished} finished runs returned a card${partial ? `, ${partial} of them partial` : ""}. ` +
    `${s.stopped ? `${plural(s.stopped, "run")} the visitor stopped are not counted.` : "None stopped early."}`;
  const ttcTitle =
    `Median time from start to card, over ${plural(ttc.n, "card")}. ${usesMax ? "Slowest" : "p95"} ${fmtSec(upper)}` +
    `${!usesMax && ttc.max !== null ? `, slowest ${fmtSec(ttc.max)}` : ""}.`;
  const costTitle =
    (s.cost.total !== null
      ? `${fmtUsd(s.cost.total)} in all; a run is ${fmtTokens(s.cost.tokensInP50)} tokens in, ${fmtTokens(s.cost.tokensOutP50)} out at the median. `
      : "No token counts in this window. ") +
    (price
      ? `Each run at the list price of its own model, now ${snap.model} ($${price.inputPerMTok} in / $${price.outputPerMTok} out per million tokens); cached input priced in full, so an upper bound.`
      : `No list price on file for ${snap.model}, so its runs have no estimate.`);

  return (
    <div className="rd-kpis">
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
        <N n={full.n} of="finished" />
      </Tile>

      <Tile label="Time to card" id="rd-k-ttc" title={ttcTitle}>
        <p className="rd-kpi-value">
          {fmtSec(ttc.p50)}
          <span className="rd-kpi-unit">median</span>
        </p>
        <N n={ttc.n} of={`cards · ${usesMax ? "max" : "p95"} ${fmtSec(upper)}`} />
      </Tile>

      <Tile label="Cost per run" id="rd-k-cost" title={costTitle}>
        <p className="rd-kpi-value">
          {fmtUsd(s.cost.p50)}
          <span className="rd-kpi-unit">est., median</span>
        </p>
        <N n={s.cost.n} of={s.cost.total !== null ? `runs · ${fmtUsd(s.cost.total)} in all` : "runs"} />
      </Tile>
    </div>
  );
}
