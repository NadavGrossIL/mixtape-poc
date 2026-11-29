// The generate run's state — whether a mixtape is being made, the stream's
// stage, the progress log, the seed being read, and the run's error — as
// one reducer, plus the waiting screen's phase and headline worked out from
// it. Kept out of the hook so both are unit-tested under Node
// (server/test/generationRun.test.ts). useGeneration dispatches these
// actions at the points its setters used to run; what the visitor is told
// stays there.

import type { LogTrack } from "./types.ts";

// the generate stream's stage, as its events report it
export type Stage = "seeding" | "curating" | "resolving" | null;

// a mixtape is eight songs (curator.ts); the waiting sleeve rules that many
// rows, and the headline counts against it until the card says otherwise
export const CARD_SLOTS = 8;

// What failed, shown under the composer. `detail` is the server's own
// words for what went wrong, shown under the friendly line — the log panel
// has the rest of the run. `booked`: the error is a cap, not a fault.
export interface GenerationError {
  message: string;
  detail: string | null;
  booked: boolean;
}

// What this run was asked, as it was sent (2026-11-29). The composer stays
// editable during a run, so its live text can say something that was never
// sent; the waiting sleeve prints this instead, as the card will. `seed` is
// the playlist's name: the picker's until the `seeding` event names it (a
// pasted link knows only its id until then).
export interface Submitted {
  prompt: string;
  seed: string | null;
}

// A song in the log, and whether Spotify is checking it right now: a
// `resolving` event names it, its `resolved` ends it. The server checks three
// at a time (spotify.ts resolveTracks), so this is what lets the sleeve mark
// those three and call the rest queued, not all eight "checking" (2026-11-29).
// On the track, not in a list beside it, so the screen gets it with the log.
export type RunTrack = LogTrack & { checking?: boolean };

export interface GenerationState {
  loading: boolean;
  // real progress, driven only by SSE events from the backend
  stage: Stage;
  logTracks: (RunTrack | undefined)[]; // sparse until every "track" lands
  // what the curator has looked up on Spotify so far, oldest first: the
  // waiting screen's first real lines, before any song is written
  searches: string[];
  submitted: Submitted | null;
  error: GenerationError | null;
  // bumps on every failure so the alert is scrolled into view even when the
  // same line lands twice in a row (a capped visitor pressing again);
  // ErrorAlert's focusKey. Never reset.
  errorTick: number;
}

export type GenerationAction =
  | { type: "started"; prompt: string; seed: string | null }
  | { type: "seeding"; name?: string }
  | { type: "stage"; stage: "curating" | "resolving" }
  | { type: "search"; query: string }
  | { type: "track"; index: number; artist: string; title: string }
  | { type: "checking"; index: number }
  | { type: "resolved"; index: number; resolved: boolean }
  | { type: "failed"; error: GenerationError }
  | { type: "finished" };

export const generationIdle: GenerationState = {
  loading: false,
  stage: null,
  logTracks: [],
  searches: [],
  submitted: null,
  error: null,
  errorTick: 0,
};

export function generationRun(state: GenerationState, action: GenerationAction): GenerationState {
  switch (action.type) {
    case "started":
      return {
        ...state,
        loading: true,
        error: null,
        stage: null,
        logTracks: [],
        searches: [],
        submitted: { prompt: action.prompt.trim(), seed: action.seed || null },
      };
    case "seeding": {
      // the server's name for the playlist wins: it is the one the card prints
      const name = action.name?.trim();
      const submitted =
        name && state.submitted ? { ...state.submitted, seed: name } : state.submitted;
      return { ...state, stage: "seeding", submitted };
    }
    case "stage":
      // the same value twice is no change, as a useState setter would see it
      return state.stage === action.stage ? state : { ...state, stage: action.stage };
    case "search": {
      const query = action.query.trim();
      // an empty query says nothing, and the model re-asking the same thing
      // twice in a row is one line, not two
      if (!query || state.searches.at(-1) === query) return state;
      return { ...state, searches: [...state.searches, query] };
    }
    case "track": {
      const next = [...state.logTracks];
      next[action.index] = { artist: action.artist, title: action.title };
      return { ...state, logTracks: next };
    }
    case "checking": {
      const cur = state.logTracks[action.index];
      // a song not written yet, or one already being checked: nothing to mark
      if (!cur || cur.checking) return state;
      const next = [...state.logTracks];
      next[action.index] = { ...cur, checking: true };
      return { ...state, logTracks: next };
    }
    case "resolved": {
      const next = [...state.logTracks];
      const cur = next[action.index]; // local so TS narrows the sparse slot
      if (cur) {
        const { checking: _done, ...song } = cur;
        next[action.index] = { ...song, resolved: action.resolved };
      }
      return { ...state, logTracks: next };
    }
    case "failed":
      return { ...state, error: action.error, errorTick: state.errorTick + 1 };
    // the run's `finally`. The stage and log stay as they ended: they only
    // show while loading, and the next start clears them.
    case "finished":
      return { ...state, loading: false };
  }
}

// ── the waiting screen's phase and headline ──
//
// The headline is the one line on the laptop's waiting screen that says
// what is really happening, in the type the visitor reads first; the studio
// chatter sits under it, smaller, as flavour (2026-11-29). A design panel
// found the jokes reading as the status and the real step lost among them.
// It is worked out only from what the stream has reported: a phase is never
// shown before its event arrives.

export type WaitPhase = "starting" | "seeding" | "searching" | "writing" | "checking";

type Progress = Pick<GenerationState, "stage" | "logTracks" | "searches"> & {
  submitted?: Submitted | null;
};

export function waitPhase({ stage, logTracks }: Progress): WaitPhase {
  if (stage === "resolving") return "checking";
  if (stage === "seeding") return "seeding";
  // songs are written while the stage is still "curating"
  if (logTracks.some(Boolean)) return "writing";
  if (stage === "curating") return "searching";
  return "starting";
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function waitHeadline(p: Progress): string {
  const written = p.logTracks.filter(Boolean).length;
  switch (waitPhase(p)) {
    case "starting":
      // a playlist alone is a valid ask: then there is no prompt to read
      return p.submitted?.seed && !p.submitted.prompt
        ? "Reading your playlist"
        : "Reading your prompt";
    case "seeding":
      return "Reading your playlist";
    case "searching":
      // the stage has started but the model has not asked Spotify anything yet
      return p.searches.length
        ? `Searching Spotify · ${plural(p.searches.length, "search", "searches")}`
        : "Picking the songs";
    case "writing":
      return `Writing the card · ${written} of ${Math.max(CARD_SLOTS, p.logTracks.length)}`;
    case "checking": {
      // a song Spotify could not find has been checked too: it is done
      const checked = p.logTracks.filter((t) => t && t.resolved !== undefined).length;
      return `Checking each song on Spotify · ${checked} of ${written}`;
    }
  }
}
