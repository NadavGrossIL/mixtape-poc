// The refine run's state — the refine box's text, whether a refine is in
// flight, its stage and progress log, and its error — as one reducer, kept
// out of the hook so it is unit-tested under Node
// (server/test/refineRun.test.ts). useRefine dispatches these actions at the
// points its setters used to run; what the visitor is told stays there.

import type { AdjustLogLine, MixCard } from "./types.ts";
import { changedTrackIds, replacedSongs, type ReplacedSong } from "./card.ts";

// the refine stream's stage, as its events report it
export type RefineStage = "adjusting" | "resolving" | null;

// What failed, shown under the refine box. `detail` is the server's own
// words, under the friendly line; `booked`: the error is a cap, not a
// fault.
export interface RefineError {
  message: string;
  detail: string | null;
  booked: boolean;
}

// How the last refine ended, shown where its log was until the next run.
// "changed": which songs are new (card.ts changedTrackIds; empty when only
// the words changed), what each replaced (card.ts replacedSongs), the card
// the run delivered, and whether it was typed in the box or a row's replace.
// "stopped": the visitor pressed STOP; the card is untouched, and saying so
// is the only sign the tap did anything. "undone": the earlier card is back.
export type RefineOutcome =
  | { kind: "changed"; ids: string[]; replaced: ReplacedSong[]; result: MixCard; typed: boolean }
  | { kind: "stopped" }
  | { kind: "undone" };

export interface RefineState {
  text: string;
  adjusting: boolean;
  stage: RefineStage;
  log: AdjustLogLine[];
  error: RefineError | null;
  outcome: RefineOutcome | null;
  // The card exactly as it was sent to the last refine that went through —
  // the same object, threadId, refs and order untouched — or null. Undo puts
  // it back (one level), and useRefine hands it out as `previous`. Kept
  // across a later failed or stopped run: the card on screen is still that
  // refine's result, so this is still what came before it.
  previous: MixCard | null;
  // Bumped on every failure, so the alert scrolls into view even when the
  // same line lands twice in a row (a capped visitor tapping replace again);
  // ErrorAlert's focusKey. A replace is tapped up in the track list, and the
  // alert sits under the whole card — on a phone, off-screen. Never reset.
  errorTick: number;
}

export type RefineAction =
  | { type: "textChanged"; text: string }
  | { type: "started" }
  | { type: "stage"; stage: RefineStage }
  | { type: "change"; line: AdjustLogLine }
  | { type: "resolved"; index: number; resolved: boolean }
  | { type: "succeeded"; before: MixCard; after: MixCard; typed: boolean }
  | { type: "undone" }
  | { type: "stopped" }
  | { type: "failed"; error: RefineError }
  | { type: "finished" }
  | { type: "reset" };

export const refineIdle: RefineState = {
  text: "",
  adjusting: false,
  stage: null,
  log: [],
  error: null,
  outcome: null,
  previous: null,
  errorTick: 0,
};

// Whether the undo button is offered (2026-11-29), one level: after a typed
// refine went through, while the card on screen is still the very object it
// delivered. A drag, a row's replace or anything else that edits the card
// makes a new object, and from then on putting the earlier card back would
// silently throw that edit away, so the button goes. So does the next
// refine's start, whatever its end (`started` clears the outcome): a failed,
// capped or stopped run leaves the card as it was, but one undo button per
// refine is the rule a visitor can predict. A replace is not undone either:
// its row's own ↻ is the way to change that song again.
//
// Undo calls nothing: the server keeps the last few trusted versions of a
// card (server/trustedCards.ts), and save and share send the card on screen
// so it can pick the one the browser holds. The refine stays counted.
export function canUndo(state: RefineState, card: MixCard | null): boolean {
  const o = state.outcome;
  return (
    !state.adjusting &&
    state.previous !== null &&
    o?.kind === "changed" &&
    o.typed &&
    card !== null &&
    card === o.result
  );
}

// What each row of the card is being replaced with, while a refine runs: the
// song its `change` line names, or null. The refine log listed the incoming
// songs while the card still showed the old ones unmarked, so the screen told
// two stories at once (2026-11-29 design panel); this lets each row say it.
// Positions, not identities: a change line's index is a place on the card
// that was sent, and drag is off while a refine is in flight, so the places
// hold. The last line for a place wins. A line naming the song already there
// (cardDiff.ts reports a rewritten note as a change) replaces nothing, so it
// marks nothing.
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
export function incomingSongs(
  log: AdjustLogLine[],
  tracks: { artist: string; title: string }[]
): (AdjustLogLine | null)[] {
  return tracks.map((t, i) => {
    const line = log.findLast((l) => l.index === i);
    if (!line || (same(line.artist, t.artist) && same(line.title, t.title))) return null;
    return line;
  });
}

export function refineRun(state: RefineState, action: RefineAction): RefineState {
  switch (action.type) {
    case "textChanged":
      return { ...state, text: action.text };
    // the run's start; the text stays, so a failed refine can be retried
    case "started":
      return { ...state, adjusting: true, error: null, stage: null, log: [], outcome: null };
    case "stage":
      // the same value twice is no change, as a useState setter would see it
      return state.stage === action.stage ? state : { ...state, stage: action.stage };
    case "change":
      return { ...state, log: [...state.log, action.line] };
    case "resolved":
      return {
        ...state,
        log: state.log.map((l) =>
          l.index === action.index ? { ...l, resolved: action.resolved } : l
        ),
      };
    // the merged card is App's; here the box empties and the run's result
    // is kept, so the card can say what changed
    case "succeeded":
      return {
        ...state,
        text: "",
        previous: action.before,
        outcome: {
          kind: "changed",
          ids: changedTrackIds(action.before, action.after),
          replaced: replacedSongs(action.before, action.after),
          result: action.after,
          typed: action.typed,
        },
      };
    // the earlier card is App's again (useRefine hands it back); one level,
    // so there is nothing further to put back
    case "undone":
      return state.outcome?.kind === "changed"
        ? { ...state, previous: null, outcome: { kind: "undone" } }
        : state;
    case "stopped":
      return { ...state, outcome: { kind: "stopped" } };
    case "failed":
      return { ...state, error: action.error, errorTick: state.errorTick + 1 };
    // the run's `finally`: the log goes, the error stays on screen
    case "finished":
      return { ...state, adjusting: false, stage: null, log: [] };
    // A new run or "make another one": the old card's error and unsent
    // text go. It used to clear the error's text and detail but not its
    // booked flag; dropping the whole object also drops that flag, which
    // is harmless: every later failure sets it explicitly. Only ever
    // dispatched while no refine is in flight, so the rest is idle already.
    case "reset":
      return { ...state, text: "", error: null, outcome: null, previous: null };
  }
}
