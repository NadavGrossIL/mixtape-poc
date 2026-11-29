import { type RunReceipt as Receipt } from "../card";

// How the card was made, in the panel beside it on a laptop: the curator's
// Spotify searches, the songs it wrote and how many Spotify found, with the
// searches themselves behind a native disclosure. The run's trace used to
// vanish the moment the card landed, leaving the panel three controls over
// bare wall (2026-11-29 design panel); this keeps the true part of it.
//
// Only real numbers (card.ts runReceipt), and every one is the first
// version's: after a refine the heading says so, so it never claims songs
// that are no longer on the card. card.css shows it on the laptop layout
// only; on a phone it would be one more block between the card and the
// save button.
export default function RunReceipt({
  receipt,
  searches,
}: {
  receipt: Receipt;
  searches: readonly string[];
}) {
  const { refined, written, found, total } = receipt;
  const facts = [
    receipt.searches > 0 &&
      `${receipt.searches} Spotify search${receipt.searches === 1 ? "" : "es"}`,
    `${written} song${written === 1 ? "" : "s"} written`,
    `${found} of ${total} found on Spotify`,
  ].filter(Boolean);
  return (
    <div className="run-receipt">
      <div className="run-receipt-head">
        {refined ? "how the first version was made" : "how this was made"}
      </div>
      <div className="run-receipt-facts">{facts.join(" · ")}</div>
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
