// The generate run's state — whether a mixtape is being made, the stream's
// stage, the sleeve's rows, what was sent, the run's log (runLog.ts), and
// how it ended — as one reducer, plus the waiting screen's phase, headline
// and counts worked out from it. Kept out of the hook so all of it is
// unit-tested under Node (server/test/generationRun.test.ts). useGeneration
// dispatches these actions as the stream's events arrive; what the visitor
// is told is worded in messages.ts.

import type { LogTrack } from "./types.ts";
import type { RunFailure } from "./runFailure.ts";
import { type NoticeContent, runNotice } from "./messages.ts";
import { type RunLog, type RunLogEvent, newRunLog, runLogReducer } from "./runLog.ts";

// the generate stream's stage, as its events report it
export type Stage = "seeding" | "curating" | "resolving" | null;

// a mixtape is eight songs (curator.ts); the waiting sleeve rules that many
// rows, and the counts say "of 8" until the card says otherwise
export const CARD_SLOTS = 8;

// What this run was asked, as it was sent (2026-11-29). The composer stays
// editable during a run, so its live text can say something that was never
// sent; the waiting sleeve prints this instead, as the card will. `seed` is
// the playlist's name: the picker's until the `seeding` event names it (a
// pasted link knows only its id until then).
export interface Submitted {
  prompt: string;
  seed: string | null;
}

// A song on the sleeve, and whether Spotify is checking it right now: a
// `resolving` event names it, its `resolved` ends it. The server checks three
// at a time (spotify.ts resolveTracks), so this is what lets the sleeve mark
// those three and call the rest queued, not all eight "checking" (2026-11-29).
// The sleeve's ✓ marks are paced (useGeneration); the run log's checks are
// not — they keep Spotify's real times.
export type RunTrack = LogTrack & { checking?: boolean };

// A run that stopped or failed after doing work (2026-11-29, design spec
// §0.1 / §C): the screen keeps it — the sleeve as it was, the frozen trace,
// every search — instead of dropping back to home. A design panel named
// "never throw away the agent's work" the single most valuable change.
export interface GenerationHalted {
  kind: "stopped" | "failed";
  notice: NoticeContent;
  written: number;
  phase: WaitPhase;
}

export interface GenerationState {
  loading: boolean;
  // real progress, driven only by SSE events from the backend
  stage: Stage;
  logTracks: (RunTrack | undefined)[]; // sparse until every "track" lands
  submitted: Submitted | null;
  // the run, observed: searches, writes, checks, on one clock (runLog.ts).
  // Kept after the run (it made take 1, or it is the halted screen's trace);
  // replaced by the next start.
  run: RunLog | null;
  // performance.now() taken just before the fetch: the run's clock origin
  startedAt: number | null;
  // `done` arrived and the sleeve is putting its ✓ marks down one at a time:
  // the run is finished, so STOP is disabled (a stop now would throw away
  // completed, counted work)
  finishing: boolean;
  halted: GenerationHalted | null;
  // a failure or stop with no work to keep: home, with this under the composer
  error: NoticeContent | null;
  // bumps on every failure, halted or not, so the Notice takes focus even
  // when the same words land twice in a row (a capped visitor pressing
  // again). Never reset.
  errorTick: number;
}

export type GenerationAction =
  | { type: "started"; prompt: string; seed: string | null; at?: number }
  | { type: "seeding"; name?: string }
  | { type: "stage"; stage: "curating" | "resolving" }
  | { type: "track"; index: number; artist: string; title: string }
  | { type: "checking"; index: number }
  | { type: "resolved"; index: number; resolved: boolean }
  // the run's log: every event, with its arrival on the run's clock
  | { type: "log"; event: RunLogEvent }
  // `done` arrived: the log ends now (one clock), the reveal goes on
  | { type: "done" }
  // the run's catch. `arrival` ends the log; `limited`: a guest, told what
  // counts toward today's (the owner has no cap)
  | { type: "failed"; failure: RunFailure; limited: boolean; arrival: number }
  // `ok`: the card arrived and is going on screen
  | { type: "finished"; ok?: boolean }
  // "start over" from a halted run, or a home Notice put away
  | { type: "dismiss" };

export const generationIdle: GenerationState = {
  loading: false,
  stage: null,
  logTracks: [],
  submitted: null,
  run: null,
  startedAt: null,
  finishing: false,
  halted: null,
  error: null,
  errorTick: 0,
};

// Did the run do work worth keeping on screen? A search asked or answered,
// or a song written. "seeding"/"curating" alone are not: a seed playlist
// that couldn't be read has nothing to keep.
export function didWork(run: RunLog | null): boolean {
  return !!run && (run.searches.length > 0 || run.writes.length > 0);
}

export function generationRun(state: GenerationState, action: GenerationAction): GenerationState {
  switch (action.type) {
    case "started":
      return {
        ...state,
        loading: true,
        error: null,
        halted: null,
        finishing: false,
        stage: null,
        logTracks: [],
        submitted: { prompt: action.prompt.trim(), seed: action.seed || null },
        run: newRunLog("make", 1, action.prompt.trim()),
        startedAt: action.at ?? null,
      };
    case "seeding": {
      // the server's name for the playlist wins: it is the one the card prints
      const name = action.name?.trim();
      const submitted = name && state.submitted ? { ...state.submitted, seed: name } : state.submitted;
      return { ...state, stage: "seeding", submitted };
    }
    case "stage":
      // the same value twice is no change, as a useState setter would see it
      if (state.stage === action.stage) return state;
      return { ...state, stage: action.stage };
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
    case "log":
      if (!state.run) return state;
      return { ...state, run: runLogReducer(state.run, action.event) };
    case "done":
      return { ...state, finishing: true };
    case "failed": {
      const f = action.failure;
      const kind = f.kind === "aborted" ? "stopped" : "failed";
      const run = state.run ? runLogReducer(state.run, { type: "end", status: kind, arrival: action.arrival }) : null;
      const written = state.logTracks.filter(Boolean).length;
      const worked = didWork(state.run);
      const phase = waitPhase(state);
      // the copy table reads "no work" from a null phase and no songs
      const notice = runNotice("generate", f, { limited: action.limited, written, phase: worked ? phase : null });
      // a run that never got going (a cap, offline before the stream, a stop
      // in the first seconds) has nothing to keep: home, the Notice under
      // the composer
      if (!worked) return { ...state, run, error: notice, halted: null, errorTick: state.errorTick + 1 };
      return { ...state, run, error: null, halted: { kind, notice, written, phase }, errorTick: state.errorTick + 1 };
    }
    // the run's `finally`. The stage and rows stay as they ended (a halted
    // screen shows them); the next start clears them.
    case "finished":
      return { ...state, loading: false, finishing: false, halted: action.ok ? null : state.halted };
    case "dismiss":
      return { ...state, halted: null, error: null };
  }
}

// ── the waiting screen's phase, headline and counts ──
//
// The headline is the phase only, in plain words; the numbers are the
// counts line under it (2026-11-29, design spec §A.2 — it was one line,
// "Searching Spotify · 7 searches", that wrapped in the 420px column once the
// clock joined it). Worked out only from what the stream has reported: a
// phase is never shown before its event arrives.

export type WaitPhase = "starting" | "seeding" | "searching" | "writing" | "checking";

type Progress = Pick<GenerationState, "stage" | "logTracks"> & {
  // only the count is read: the run log's searches, or a list of queries
  searches?: readonly unknown[];
  searchCount?: number;
  // the run log's Spotify results at their true arrival. The counts follow
  // these, as the trace beside them does, not the sleeve's paced marks: the
  // panel said "2 checked" over a chart reading "8 checked" (2026-11-29)
  checks?: readonly { resolved: boolean }[];
  submitted?: Submitted | null;
  finishing?: boolean;
};

export function waitPhase({ stage, logTracks }: Pick<Progress, "stage" | "logTracks">): WaitPhase {
  if (stage === "resolving") return "checking";
  if (stage === "seeding") return "seeding";
  // songs are written while the stage is still "curating"
  if (logTracks.some(Boolean)) return "writing";
  if (stage === "curating") return "searching";
  return "starting";
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const searchesOf = (p: Progress) => p.searchCount ?? p.searches?.length ?? 0;

export function waitHeadline(p: Progress): string {
  if (p.finishing) return "Finished";
  switch (waitPhase(p)) {
    case "starting":
      // a playlist alone is a valid ask: then there is no prompt to read
      return p.submitted?.seed && !p.submitted.prompt ? "Reading your playlist" : "Reading your prompt";
    case "seeding":
      return "Reading your playlist";
    case "searching":
      // the stage has started but the model has not asked Spotify anything yet
      return searchesOf(p) ? "Searching Spotify" : "Picking the songs";
    case "writing":
      return "Writing the card";
    case "checking":
      // "Checking on Spotify", not "each song": the 420px column
      return "Checking on Spotify";
  }
}

// "7 searches · 3 of 8 written · 2 checked · 1 unverified": each segment from
// the moment its fact exists. A song Spotify could not find has been checked
// too, and is said apart in the card's word for it ("checked" alone read as
// a find). `checked` counts the sleeve's revealed marks, so the line and the
// sleeve beside it never disagree.
export function waitCounts(p: Progress): string {
  if (p.finishing) return "Finished — putting the card down";
  const n = searchesOf(p);
  const written = p.logTracks.filter(Boolean).length;
  const phase = waitPhase(p);
  const parts: string[] = [];
  if (n) parts.push(plural(n, "search", "searches"));
  if (written) parts.push(`${written} of ${Math.max(CARD_SLOTS, p.logTracks.length)} written`);
  if (phase === "checking") {
    const checked = p.checks ? p.checks.length : p.logTracks.filter((t) => t && t.resolved !== undefined).length;
    const missed = p.checks
      ? p.checks.filter((c) => !c.resolved).length
      : p.logTracks.filter((t) => t && t.resolved === false).length;
    parts.push(`${checked} checked`);
    if (missed) parts.push(`${missed} unverified`);
  }
  if (!parts.length) return phase === "seeding" ? "reading the playlist's songs" : "waiting for the first search";
  return parts.join(" · ");
}

// The phone's log line (it has no status block, design spec §H): the phase
// in the log's voice, the counts, and the clock — "looking songs up on
// Spotify · 3 searches · 0:12".
export function phoneLogLine(p: Progress): string {
  const n = searchesOf(p);
  const written = p.logTracks.filter(Boolean).length;
  if (p.finishing) return "finished — putting the card down";
  switch (waitPhase(p)) {
    case "starting":
      return p.submitted?.seed && !p.submitted.prompt ? "reading your playlist" : "reading your prompt";
    case "seeding":
      return "reading your playlist";
    case "searching":
      return n ? `looking songs up on Spotify · ${plural(n, "search", "searches")}` : "picking the songs";
    case "writing":
      return `writing the card · ${written} of ${Math.max(CARD_SLOTS, p.logTracks.length)}`;
    case "checking": {
      const checked = p.logTracks.filter((t) => t && t.resolved !== undefined).length;
      return `checking on Spotify · ${checked} of ${written}`;
    }
  }
}
