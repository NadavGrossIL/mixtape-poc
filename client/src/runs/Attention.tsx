import { attentionLine, plural, quietLine, type Attention as Verdict } from "../runsData.ts";

// The first thing on the page: should the owner act? Either one quiet line,
// or "Needs a look" with up to three items, each one line and one control
// that filters the fleet to exactly those runs. The rules live beside
// attention() in runsData.ts. Never colour alone: the heading says it.

export default function Attention({
  verdict,
  focus,
  onShow,
}: {
  verdict: Verdict;
  focus: string | null;
  onShow: (key: string) => void;
}) {
  if (verdict.kind === "quiet") {
    return (
      <section className="ra rd-sheet" data-state="quiet" aria-label="Should I act?">
        <p className="ra-quiet">{quietLine(verdict)}</p>
      </section>
    );
  }
  return (
    <section className="ra rd-sheet" data-state="act" aria-labelledby="ra-title">
      <h2 className="ra-title" id="ra-title">
        Needs a look
      </h2>
      <ul className="ra-list">
        {verdict.items.map((it) => (
          <li key={it.key} className="ra-item">
            <p className="ra-line">
              {attentionLine(it)}
              {it.note ? <span className="ra-note"> · {it.note}</span> : null}
            </p>
            <button
              type="button"
              className="rd-chip ra-show"
              aria-pressed={focus === it.key}
              onClick={() => onShow(it.key)}
            >
              {it.ids.length === 1 ? "Show this run" : `Show these ${plural(it.ids.length, "run")}`}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
