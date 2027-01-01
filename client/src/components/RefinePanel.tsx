import { useEffect, useId, useRef } from "react";
import useMediaQuery from "../hooks/useMediaQuery";
import StudioChatter from "./StudioChatter";
import LogLine from "./LogLine";
import Notice from "./Notice";
import RunStatus from "./RunStatus";
import { type Refine } from "../hooks/useRefine";
import { takeNotice, undoAside } from "../messages";
import { liveNow } from "../runLog";
import { runSteps } from "../runSteps";

// The refine box beside (laptop) or under (phone) the card: the input and
// REFINE / STOP, then one slot under it that holds at most one thing. On a
// phone that is the run's live log, its notice when it failed or was
// stopped, or how the last refine ended (with undo or redo). On a laptop it
// is only that notice: the live status and the outcome are in the record
// sheet's head (RefineLiveStatus, RefineOutcome), so a refine that starts or
// goes through doesn't move the record under this box. This is the only UI for
// useRefine, so it takes that hook's whole return value as one prop. `jam`:
// the card on screen is a jam set, so the copy speaks to a circle of players.
//
// The phone's log scrolls itself into view. The save dock is sticky and can
// cover this panel, which sits right above the dock's place in the page:
// without the scroll, a refine typed with the box barely in view (where a
// keyboard user's Tab puts it) runs its whole course behind the dock.
// card.css gives the panel's parts a scroll margin the height of the dock.

// The laptop layout's width (card.css, "desk"): the running refine's status
// is a different component there (RunStatus vs the phone's log lines), so
// the panel asks the same media query the stylesheet does.
const DESK = "(min-width: 1120px)";
const useDesk = () => useMediaQuery(DESK);

const cursor = (
  <span className="cursor" aria-hidden>
    ▮
  </span>
);

// The placeholder is marked as an example ("e.g."), in the dimmer
// placeholder ink (card.css), so it can't be read as typed text: after a
// refine it could pass for the note just sent.
function placeholderFor(jam: boolean, hasTake: boolean): string {
  if (hasTake) return "anything else? e.g. a slower ending";
  return jam ? "e.g. easier songs, more singalongs" : "e.g. less 80s, more instrumental";
}

// the live status, from the run's own events. The headline is the step the
// step list says is running now, so the two never disagree. No search count:
// the searches are in the open "How it was made".
function refineStatusOf({ stage, log, swapping, run, startedAt }: Refine): { headline: string; counts: string } {
  const changes = new Set(log.map((l) => l.index)).size;
  const checked = log.filter((l) => l.resolved !== undefined).length;
  const counts = stage === "resolving" ? `${checked} of ${changes}` : changes > 0 ? `${changes} changed` : "";
  const now = run && startedAt !== null ? liveNow(run, performance.now() - startedAt) : undefined;
  const current = run ? runSteps(run, now).steps.filter((s) => s.running && s.n !== null).at(-1) : undefined;
  if (current) return { headline: current.sentence.replace(/…$/, ""), counts };
  if (stage === "resolving") return { headline: "Checking on Spotify", counts };
  if (changes > 0) return { headline: swapping !== null ? "Replacing the song" : "Changing the songs", counts };
  // a replace has no note to read
  return { headline: swapping !== null ? "Finding another song" : "Reading your note", counts };
}

// How the last refine ended (tone "done"; useRefine announced it once), as
// the Notice's content and its one control: "↶ Back to take 1" with its
// tail ("· doesn't use a refine"), or "↷ Back to take 2" alone. A laptop shows it in the sheet's head
// (RefineOutcome, in the take line's slot); a phone under the refine box.
function useOutcomeNotice(
  refine: Refine,
  { limited, connected, refineLimit }: { limited: boolean; connected: boolean; refineLimit: number | null }
) {
  const { adjusting, outcome, changedAt } = refine;
  const noteId = useId();
  // The control and the one note about it share a row, so the outcome is two
  // lines tall unless its words wrap: it fits the slot the live status has,
  // and the record under it stays put. The control names where it goes; its
  // accessible name keeps the verb.
  return (() => {
    if (adjusting || !outcome) return null;
    if (outcome.kind === "undone") {
      return {
        // the link alone: the tabs already show the undo (the dot on take 1,
        // "Take 2 undone") and useRefine announced it. `bare` drops the title
        // and its ✓, only when the link is there: with nothing to offer, the
        // title stays, so the slot is never an empty box
        content: refine.redoable
          ? { ...takeNotice({ kind: "undone", backTo: outcome.parentTake }), title: "" }
          : takeNotice({ kind: "undone", backTo: outcome.parentTake }),
        bare: refine.redoable,
        actions: refine.redoable ? (
          <button
            type="button"
            className="btn-ghost btn-ghost--text refine-redo"
            onClick={refine.redo}
            aria-label={`Redo — back to take ${outcome.take}`}
          >
            {/* one verb for both ways: "Back to take 1", "Back to take 2" */}
            <span aria-hidden>↷</span> Back to take {outcome.take}
          </button>
        ) : null,
        moved: true,
      };
    }
    const words = changedAt.length === 0;
    const content = outcome.redone
      ? takeNotice({ kind: "redone", take: outcome.take, positions: changedAt, words })
      : !outcome.typed
        ? takeNotice({ kind: "replaced", take: outcome.take, positions: changedAt })
        : words
          ? takeNotice({ kind: "words", take: outcome.take })
          : takeNotice({ kind: "changed", take: outcome.take, positions: changedAt });
    // said once, beside the control it is about: only after the refine
    // itself, not after a redo; nothing for the owner
    const note = refine.undoable && !outcome.redone ? undoAside({ limited, connected, refineLimit }) : undefined;
    return {
      content,
      // one level of undo, a real button that says where it goes back to
      // (refineRun.ts canUndo says when it is offered)
      actions: refine.undoable ? (
        <>
          <button
            type="button"
            className="btn-ghost btn-ghost--text refine-undo"
            onClick={refine.undo}
            aria-label={`Undo — back to take ${outcome.parentTake}`}
            aria-describedby={note ? noteId : undefined}
          >
            <span aria-hidden>↶</span> Back to take {outcome.parentTake}
          </button>
          {/* its tail on the same line: "↶ Back to take 1 · doesn't use a
              refine" */}
          {note && (
            <span className="notice-aside refine-undo-note" id={noteId}>
              <span aria-hidden>· </span>
              {note}
            </span>
          )}
        </>
      ) : null,
      moved: Boolean(outcome.redone),
      bare: false,
    };
  })();
}

// A laptop's finished refine: its outcome and undo in the sheet head's line,
// because under the box it would push the sheet down 102px. null on a phone,
// where RefinePanel keeps it under the box.
export function RefineOutcome({
  refine,
  limited = true,
  connected = false,
}: {
  refine: Refine;
  limited?: boolean;
  connected?: boolean;
}) {
  const desk = useDesk();
  const n = useOutcomeNotice(refine, { limited, connected, refineLimit: null });
  if (!desk || !n) return null;
  return (
    <Notice
      {...n.content}
      className={"refine-outcome refine-outcome--sheet" + (n.bare ? " refine-outcome--bare" : "")}
      actions={n.actions}
      focusKey={n.moved ? refine.outcomeTick : undefined}
    />
  );
}

// A laptop's running refine, said in the record's summary-line slot (App
// passes it to RunPanel). Under the box it would push the record down, and
// the old take's "Made in…" line would stay over the new run. null on a
// phone (its log lines stay in the refine box) and when nothing runs.
export function RefineLiveStatus({ refine }: { refine: Refine }) {
  const desk = useDesk();
  if (!desk || !refine.adjusting) return null;
  const status = refineStatusOf(refine);
  return (
    <div className="refine-status">
      <RunStatus variant="compact" headline={status.headline} counts={status.counts} />
    </div>
  );
}

export default function RefinePanel({
  refine,
  jam = false,
  hasTake = false,
  limited = true,
  connected = false,
  refineLimit = null,
  disabled = false,
}: {
  refine: Refine;
  jam?: boolean;
  // a refine has gone through on this card (a take beyond the first)
  hasTake?: boolean;
  // the visitor has daily allowances: undo's aside says it still counts
  limited?: boolean;
  // …toward a connected account's one total, not a guest's refines
  connected?: boolean;
  // a guest's daily refines, when the client knows the number (messages.ts
  // undoAside: it is never guessed)
  refineLimit?: number | null;
  // a save is running: the box stays in its place, inert
  disabled?: boolean;
}) {
  const { stage, log, error, errorTick, adjusting, swapping } = refine;
  const statusRef = useRef<HTMLDivElement | null>(null);
  const desk = useDesk();
  // Only for a refine typed here. A row's own ↻ replace shows its work on
  // the row, where the visitor is looking: pulling the page down to this box
  // would take them away from it.
  const typed = adjusting && swapping === null;
  useEffect(() => {
    if (!typed) return;
    const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    statusRef.current?.scrollIntoView({ block: "nearest", behavior: smooth ? "smooth" : "auto" });
    // at the start and at each stage, not per line: a visitor who scrolls up
    // to watch the card mid-run is not pulled back for every song
  }, [typed, stage]);

  const status = refineStatusOf(refine);

  const outcomeNotice = useOutcomeNotice(refine, { limited, connected, refineLimit });

  return (
    <div className="refine-area">
      {/* frames refine as the optional branch, so the accent save
          button reads as the finish line */}
      <div className="refine-caption">{jam ? "Not the right crowd?" : "Not quite right?"}</div>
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
          placeholder={placeholderFor(jam, hasTake)}
          dir="auto"
          className="refine-input"
          // read-only, not disabled, while a refine runs: disabling the box
          // drops the focus of whoever just pressed Enter in it
          readOnly={refine.adjusting}
          disabled={disabled}
          aria-label="Refine the mixtape"
        />
        <button
          onClick={refine.adjusting ? refine.stop : () => refine.refine()}
          className="btn-ghost refine-btn"
          disabled={disabled}
          aria-label={refine.adjusting ? (swapping !== null ? "Stop replacing the song" : "Stop the refine") : undefined}
        >
          {refine.adjusting ? "STOP" : "REFINE"}
        </button>
      </div>
      {/* the one slot: a failed or stopped run's notice, or nothing; on a
          phone the live log and the outcome too. A laptop has those two in
          the sheet head's line (RefineLiveStatus, RefineOutcome) */}
      <div className="refine-slot" ref={statusRef}>
        {refine.adjusting && desk ? null : refine.adjusting ? (
          /* the phone keeps its log lines — every line a real SSE event;
             the flavour line sits above, in its own voice */
          <div className="refine-phone">
            <StudioChatter pool={stage === "resolving" ? "resolving" : "rewinding"} />
            <div className="progress-log refine-log" aria-hidden>
              <div className="log-line refine-step">
                {status.headline.toLowerCase()}
                {status.counts && ` · ${status.counts}`}
                {cursor}
              </div>
              {log.map((l, i) => (
                <LogLine key={i} index={l.index} track={l} />
              ))}
            </div>
          </div>
        ) : error ? (
          <Notice {...error} className="refine-notice" focusKey={errorTick} />
        ) : outcomeNotice && !desk ? (
          <Notice
            {...outcomeNotice.content}
            className={"refine-outcome" + (outcomeNotice.bare ? " refine-outcome--bare" : "")}
            actions={outcomeNotice.actions}
            // Undo and Redo replace each other under the pointer: focus moves
            // to the notice that says what happened, not to <body> and not to
            // the refine box (which would raise a phone's keyboard). A fresh
            // refine's outcome never takes focus.
            focusKey={outcomeNotice.moved ? refine.outcomeTick : undefined}
          />
        ) : null}
      </div>
    </div>
  );
}
