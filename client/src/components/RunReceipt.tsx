import { type RunReceipt as Receipt } from "../card";
import { type RunTiming } from "../generationRun";
import { directLabelText, labelsFit, runTimeline } from "../runTimeline";

// How the card was made, in the panel beside it on a laptop: the curator's
// Spotify searches and the songs it wrote, where the run's time went, and
// the searches themselves behind a native disclosure. The run's trace used
// to vanish the moment the card landed, leaving the panel three controls
// over bare wall (2026-11-29 design panel); this keeps the true part of it.
// How many songs Spotify found is the card's own legend now, not said here
// a second time.
//
// Only real numbers (card.ts runReceipt, generationRun.ts runTiming), and
// every one is the first version's: after a refine the heading says so, so
// it never claims songs that are no longer on the card. card.css shows it on
// the laptop layout only; on a phone it would be one more block between the
// card and the save button.
//
// The timeline (runTimeline.ts) is one bar split by phase, each segment as
// wide as its share of the run, with a legend in the bar's own order. The
// bar is a picture (aria-hidden) and so is the legend's layout; a screen
// reader gets the same facts once, as a sentence. The phases differ by fill
// — solid, striped, dotted — not by colour alone: the wall allows only its
// cream band of inks. When every phase's words fit under its own segment
// (runTimeline.ts labelsFit) the legend is those direct labels, aligned to
// the bar; when one doesn't (a 300ms check), it is a key in the bar's
// order with a swatch per phase. Never both: that would say it twice.
export default function RunReceipt({
  receipt,
  searches,
  timing,
}: {
  receipt: Receipt;
  searches: readonly string[];
  timing: RunTiming | null;
}) {
  const { refined, written } = receipt;
  const facts = [
    receipt.searches > 0 &&
      `${receipt.searches} Spotify search${receipt.searches === 1 ? "" : "es"}`,
    `${written} song${written === 1 ? "" : "s"} written`,
  ].filter(Boolean);
  const timeline = timing ? runTimeline(timing) : null;
  return (
    <div className="run-receipt">
      <div className="run-receipt-head">
        {refined ? "how the first version was made" : "how this was made"}
      </div>
      <div className="run-receipt-facts">{facts.join(" · ")}</div>
      {timeline && (
        <div className="run-timeline">
          <p className="vh">{timeline.sentence}</p>
          <div className="run-timeline-bar" aria-hidden>
            {timeline.segments.map((s) => (
              <span
                key={s.phase}
                className={`run-seg run-seg--${s.phase}`}
                style={{ flexGrow: s.share }}
              />
            ))}
          </div>
          {labelsFit(timeline) ? (
            <div className="run-timeline-labels" aria-hidden>
              {timeline.segments.map((s, i) => (
                <span key={s.phase} style={{ flexGrow: s.share }}>
                  {directLabelText(timeline, i)}
                </span>
              ))}
            </div>
          ) : (
            <div className="run-timeline-legend" aria-hidden>
              {timeline.segments.map((s, i) => (
                <span key={s.phase} className="run-timeline-key">
                  {i > 0 && <span className="run-timeline-sep"> · </span>}
                  <span className={`run-swatch run-seg--${s.phase}`} />
                  {s.phase} {s.label}
                </span>
              ))}
              <span className="run-timeline-total"> · {timeline.total} in all</span>
            </div>
          )}
        </div>
      )}
      {searches.length > 0 && (
        <details className="run-receipt-searches">
          <summary>what it searched for</summary>
          <ol>
            {searches.map((q, i) => (
              <li key={i}>{q}</li>
            ))}
          </ol>
        </details>
      )}
    </div>
  );
}
