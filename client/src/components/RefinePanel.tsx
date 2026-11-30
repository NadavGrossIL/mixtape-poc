import { useEffect, useId, useRef, useState } from "react";
import StudioChatter from "./StudioChatter";
import LogLine from "./LogLine";
import Notice from "./Notice";
import RunStatus from "./RunStatus";
import { type Refine } from "../hooks/useRefine";
import { takeNotice, undoAside } from "../messages";
import { liveNow } from "../runLog";
import { runSteps } from "../runSteps";

// The refine box beside (laptop) or under (phone) the card: the input and
// REFINE / STOP, then one slot under it that holds exactly one thing — the
// run's live status, its notice when it failed or was stopped, how the last
// refine ended (with undo or redo), or nothing. On a laptop the slot keeps
// one height whichever it holds (card.css, 2026-11-29 panel round 3 L1), so
// the record under it never moves when a refine starts, ends, is undone or
// redone; only a failure with a long body grows it. The only UI for useRefine, so it takes that
// hook's whole return value as one prop. `jam`: the card on screen is a jam
// set, so the copy speaks to a circle of players.
//
// 2026-11-29 (design spec §F): on a laptop the run's progress is a compact
// status line — "Changing the songs · 2 changed · 0:06" over the flavour
// aside — because the songs changing are shown where they happen: on the
// card's rows ("being replaced → …") and in the record panel's live trace.
// The old change lines and "changing the songs… ok" said it a third time.
// A phone has no panel, so it keeps its log lines, with the flavour line
// above them in its own italic voice, never inside the list of events.
// REFINE turns into STOP beside the input that started it: the status and
// its control together.
//
// The status scrolls itself into view. The save dock is sticky and, wider
// than a phone, opaque: this panel sits right above the dock's place in the
// page, so whenever the dock is riding the bottom of the screen the panel is
// under it or below the fold. A refine typed with the box barely in view (a
// keyboard user's Tab puts it exactly there) ran its whole course behind the
// dock: no log, no STOP, a card that seemed to do nothing (2026-11-29).
// card.css gives the panel's parts a scroll margin the height of the dock.

// The laptop layout's width (card.css, "desk"): the running refine's status
// is a different component there (RunStatus vs the phone's log lines), so
// the panel asks the same media query the stylesheet does.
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

// The placeholder is marked as an example ("e.g."), in the dimmer
// placeholder ink (card.css), so it can't be read as typed text — after a
// refine it was taken for the note just sent (2026-11-29 panel, M3). One
// wording on both layouts: the phone's "tweak it —" asked again what the
// caption above it already asks.
function placeholderFor(jam: boolean, hasTake: boolean): string {
  if (hasTake) return "anything else? e.g. a slower ending";
  return jam ? "e.g. easier songs, more singalongs" : "e.g. less 80s, more instrumental";
}

// the live status, from the run's own events. No search count while it
// reads the note (2026-11-29): searches are the open "How it was made"'s
// business, not the status line's.
// The headline is the step the step list says is running now (panel round
// 5: "Reading your note · 0:08" sat over a list already "Reading the
// results"): one source for both. The counts stay the refine's own.
function refineStatusOf({ stage, log, swapping, run, startedAt }: Refine): { headline: string; counts: string } {
  const changes = new Set(log.map((l) => l.index)).size;
  const checked = log.filter((l) => l.resolved !== undefined).length;
  const counts = stage === "resolving" ? `${checked} of ${changes}` : changes > 0 ? `${changes} changed` : "";
  const now = run && startedAt !== null ? liveNow(run, performance.now() - startedAt) : undefined;
  const current = run ? runSteps(run, now).steps.filter((s) => s.running && s.n !== null).at(-1) : undefined;
  if (current) return { headline: current.sentence.replace(/…$/, ""), counts };
  if (stage === "resolving") return { headline: "Checking on Spotify", counts };
  if (changes > 0) return { headline: swapping !== null ? "Replacing the song" : "Changing the songs", counts };
  // a replace has no note (owner, 2026-11-30): it said "Reading your note"
  // until its first step arrived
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
  // How the last refine ended (tone "done"; useRefine announced it once).
  // Its control and the one note about it share a row (2026-11-29, panel
  // round 3 L1/R5): the outcome is two lines tall at most, so it fits the
  // slot the live status has, and the record under it stays put. The
  // control names where it goes ("↶ Back to take 1"); its accessible name
  // keeps the verb.
  return (() => {
    if (adjusting || !outcome) return null;
    if (outcome.kind === "undone") {
      return {
        // the link alone (panel round 6): "Back to take 1." over "↷ Back to
        // take 2" said the way back twice, and the tabs already show it
        // (the dot on take 1, "Take 2 undone"). The undo itself was
        // announced once (useRefine); `bare` drops the title and its ✓
        // (only when the link is there: with nothing to offer, the title
        // stays, so the slot is never an empty box)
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
            {/* one verb for both ways (2026-11-29): "Back to take 1" and
                "Back to take 2", never "Take 2 again" */}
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
              refine" (panel round 6) */}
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

// A laptop's finished refine: its outcome and undo in the sheet head's line
// (2026-11-29: under the box it pushed the sheet down 102px when the first
// one landed). null on a phone, where RefinePanel keeps it under the box.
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
// passes it to RunPanel), not in a slot of its own under the box
// (2026-11-29, the design brief): a status that appeared under the box
// pushed the record down 102px the moment REFINE was pressed, and the old
// take's "Made in…" line stayed on screen over the new run. Here it takes
// that line's place, two lines tall like it, so nothing moves. null on a
// phone (its log lines stay in the refine box) and when nothing runs.
export function RefineLiveStatus({ refine }: { refine: Refine }) {
  const desk = useDesk();
  if (!desk || !refine.adjusting) return null;
  const status = refineStatusOf(refine);
  return (
    <div className="refine-status">
      <RunStatus
        variant="compact"
        headline={status.headline}
        counts={status.counts}
        startedAt={refine.startedAt}
        skew={refine.run?.skew ?? 0}
        frozenTotalMs={null}
        // the joke line sits on the card's foot (MixtapeCard), not here
        chatter={null}
      />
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
          className="refine-input"
          disabled={refine.adjusting || disabled}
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
      {/* the one slot: a failure or nothing; a phone's live log and
          outcome too. A laptop's live status and outcome are in the sheet
          head's line (RefineLiveStatus, RefineOutcome) */}
      <div className="refine-slot" ref={statusRef}>
        {refine.adjusting && desk ? null : refine.adjusting ? (
          /* the phone keeps its log lines — every line a real SSE event;
             the flavour line sits above, in its own voice */
          <div className="refine-phone">
            <StudioChatter pool={stage === "resolving" ? "resolving" : "rewinding"} variant="margin" />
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
