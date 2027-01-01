// The save run's state — whether a save is in flight, its stage label, the
// pressed playlist's URL and whether it landed in the visitor's library,
// and the save's error — as one reducer, kept out of the hook so it is
// unit-tested under Node (server/test/saveRun.test.ts). useSave dispatches
// these actions at the points its setters used to run.

import type { SaveNoticeContent } from "./messages.ts";

// What failed, shown under the save button: one Notice (messages.ts
// saveNotice, 2026-11-29) — the cause, what this attempt left on Spotify,
// and the one control that helps (try again, or open the playlist that
// does exist).
export type SaveError = SaveNoticeContent;

export interface SaveState {
  saving: boolean;
  stage: string | null; // "CREATING PLAYLIST…" | "ADDING N SONGS…"
  playlistUrl: string | null;
  savedToLibrary: boolean;
  // the take whose card was pressed (panel round 6): the record's tabs mark
  // that one "saved", by number, so the mark is the save's own fact and not
  // "whichever take is on the card now". null: none, or a save that didn't
  // say (an older restored card: App seeds it from the takes instead)
  savedTake: number | null;
  error: SaveError | null;
  // bumps on every failure so the notice is scrolled into view even when
  // the same line lands twice in a row (a capped visitor pressing again,
  // a second "No verified songs"); Notice's focusKey. Never reset.
  errorTick: number;
}

export type SaveAction =
  | { type: "started" }
  | { type: "stage"; stage: string }
  | { type: "succeeded"; playlistUrl: string; savedToLibrary: boolean; take?: number | null }
  | { type: "failed"; error: SaveError }
  | { type: "cardChanged" }
  | { type: "finished" }
  | { type: "reset" };

export const saveIdle: SaveState = {
  saving: false,
  stage: null,
  playlistUrl: null,
  savedToLibrary: false,
  savedTake: null,
  error: null,
  errorTick: 0,
};

export function saveRun(state: SaveState, action: SaveAction): SaveState {
  switch (action.type) {
    case "started":
      return { ...state, saving: true, error: null, stage: null };
    case "stage":
      // the same label twice is no change, as a useState setter would see it
      return state.stage === action.stage ? state : { ...state, stage: action.stage };
    case "succeeded":
      return {
        ...state,
        playlistUrl: action.playlistUrl,
        savedToLibrary: action.savedToLibrary,
        savedTake: typeof action.take === "number" && Number.isInteger(action.take) && action.take >= 1 ? action.take : null,
      };
    // also the refusal before any request (nothing found on Spotify),
    // which is why it doesn't touch `saving`
    case "failed":
      return { ...state, error: action.error, errorTick: state.errorTick + 1 };
    // the failure was about the card before this one
    case "cardChanged":
      return { ...state, error: null };
    // the run's `finally`
    case "finished":
      return { ...state, saving: false, stage: null };
    // A new run or "make another one": the pressed playlist and the save
    // error go. The tick stays, so the next failure still changes the
    // notice's focusKey. Only ever dispatched
    // while no save is in flight, so `saving` and `stage` are idle already.
    case "reset":
      return { ...state, playlistUrl: null, savedToLibrary: false, savedTake: null, error: null };
  }
}
