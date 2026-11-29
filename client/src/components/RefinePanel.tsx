import { useEffect, useRef, useState } from "react";
import StudioChatter from "./StudioChatter";
import LogLine from "./LogLine";
import ErrorAlert from "./ErrorAlert";
import { type Refine } from "../hooks/useRefine";

// The refine box under the card: the input and REFINE / STOP, the refine
// run's progress log, and its error. The only UI for useRefine, so it takes
// that hook's whole return value as one prop. `jam`: the card on screen is
// a jam set, so the copy speaks to a circle of players.
//
// Under the box, one of three things: the run's log while it runs, then how
// it ended (which songs changed, or "stopped"), or nothing.
//
// The log scrolls itself into view. The save dock is sticky and, wider than
// a phone, opaque: this panel sits right above the dock's place in the page,
// so whenever the dock is riding the bottom of the screen the panel is under
// it or below the fold. A refine typed with the box barely in view (a
// keyboard user's Tab puts it exactly there) ran its whole course behind the
// dock: no log, no STOP, a card that seemed to do nothing (2026-11-29).
// card.css gives the panel's parts a scroll margin the height of the dock.

// The laptop layout's width (card.css, "desk"), where the box sits in a
// 420px panel beside REFINE and the phone's example ran past its end
// ("…more instrument…", 2026-11-29). A placeholder is an attribute, so CSS
// cannot swap it: the panel asks the same media query the stylesheet does.
const DESK = "(min-width: 1120px)";
function useDesk() {
  const [desk, setDesk] = useState(() => window.matchMedia?.(DESK).matches ?? false);
  useEffect(() => {
    const mq = window.matchMedia?.(DESK);
    if (!mq) return;
    const on = () => setDesk(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return desk;
}

const cursor = (
  <span className="cursor" aria-hidden>
    ▮
  </span>
);

export default function RefinePanel({ refine, jam = false }: { refine: Refine; jam?: boolean }) {
  const { stage, log, error, errorTick, adjusting, swapping, changedAt } = refine;
  const logRef = useRef<HTMLDivElement | null>(null);
  const desk = useDesk();
  // Only for a refine typed here. A row's own ↻ replace shows its work on
  // the row, where the visitor is looking: pulling the page down to this box
  // would take them away from it.
  const typed = adjusting && swapping === null;
  useEffect(() => {
    if (!typed) return;
    const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    logRef.current?.scrollIntoView({ block: "nearest", behavior: smooth ? "smooth" : "auto" });
    // at the start and at each stage, not per line: a visitor who scrolls up
    // to watch the card mid-run is not pulled back for every song
  }, [typed, stage]);
  const numbers = changedAt.map((i) => String(i + 1).padStart(2, "0")).join(", ");
  return (
    <div className="refine-area">
      {/* frames refine as the optional branch, so the accent save
          button below reads as the finish line */}
      <div className="refine-caption">{jam ? "not the right crowd?" : "not quite right?"}</div>
      <div className="refine-row">
        <input
          ref={refine.inputRef}
          value={refine.text}
          onChange={(e) => refine.setText(e.target.value)}
          onKeyDown={(e) => {
            // same IME guard as the prompt box
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              refine.refine();
            }
          }}
          placeholder={
            // the same examples, shorter where the box is narrower
            desk
              ? jam
                ? "easier songs, more singalongs…"
                : "less 80s, more instrumental…"
              : jam
                ? "tweak it — easier songs, more singalongs, add a ukulele…"
                : "tweak it — less 80s, more instrumental…"
          }
          className="refine-input"
          disabled={refine.adjusting}
          aria-label="Refine the mixtape"
        />
        <button
          onClick={refine.adjusting ? refine.stop : () => refine.refine()}
          className="btn-ghost refine-btn"
        >
          {refine.adjusting ? "STOP" : "REFINE"}
        </button>
      </div>
      {refine.adjusting && (
        /* same console-log aesthetic as generate — every line is a
           real SSE event; the live region above narrates milestones */
        <div className="progress-log refine-log" aria-hidden ref={logRef}>
          <StudioChatter
            pool={stage === "resolving" ? "resolving" : "rewinding"}
            inline
          />
          {/* the step, said plainly; on a laptop it leads and the chatter
              above trails under the log, smaller (card.css) */}
          <div className="log-line refine-step">
            changing the songs…
            {stage === "resolving" ? (
              <span className="log-ok"> ok</span>
            ) : (
              cursor
            )}
          </div>
          {log.map((l, i) => (
            <LogLine key={i} index={l.index} track={l} />
          ))}
          {stage === "resolving" && (
            <div className="log-line">checking on Spotify…{cursor}</div>
          )}
        </div>
      )}
      {/* how the last refine ended. Not a live region: useRefine already
          announced it. */}
      {!refine.adjusting && refine.changed && (
        <div className="refine-outcome">
          {changedAt.length === 0 ? (
            // a refine may rewrite only the title, the vibe or a note
            "changed the words on the card"
          ) : (
            <span>
              {changedAt.length === 1
                ? `changed song ${numbers}`
                : `changed ${changedAt.length} songs: ${numbers}`}
              {" "}— marked <span className="fresh-tag fresh-tag--wall">new</span> on the card
            </span>
          )}
        </div>
      )}
      {!refine.adjusting && refine.stopped && (
        <div className="refine-outcome">stopped — nothing changed</div>
      )}
      {error && (
        <ErrorAlert
          message={error.message}
          detail={error.detail}
          booked={error.booked}
          focusKey={errorTick}
        />
      )}
    </div>
  );
}
