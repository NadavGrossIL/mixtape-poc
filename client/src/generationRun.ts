// The generate run's state — whether a mixtape is being made, the stream's
// stage, the sleeve's rows, what was sent, the run's log (runLog.ts), and
// how it ended — as one reducer, plus the waiting screen's phase, headline
// and counts worked out from it. Kept out of the hook so all of it is
// unit-tested under Node (server/test/generationRun.test.ts). useGeneration
// dispatches these actions as the stream's events arrive; what the visitor
// is told is worded in messages.ts.

import type { LogTrack, RunFailureCode } from "./types.ts";
import type { RunFailure } from "./runFailure.ts";
import { type NoticeContent, runNotice } from "./messages.ts";
import { type RunLog, type RunLogEvent, callsOf, newRunLog, openCall, runLogReducer } from "./runLog.ts";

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
  // the Mixtape · Jam toggle when it was sent: the run's own mode, so a
  // halted screen keeps its skin when the toggle moves (2026-11-29, R4)
  mode?: "mix" | "jam";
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
  // the server's code for a failure: "deadline" is said "Timed out" on the
  // spine and the chart, as the Notice says it (2026-11-29, S3)
  cause?: RunFailureCode | null;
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
  | { type: "started"; prompt: string; seed: string | null; at?: number; mode?: "mix" | "jam" }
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
const RUN_CODES: RunFailureCode[] = [
  "quota",
  "curator-offline",
  "curator-busy",
  "deadline",
  "no-card",
  "seed-unreadable",
  "spotify-auth",
  "failed",
];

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
        submitted: { prompt: action.prompt.trim(), seed: action.seed || null, ...(action.mode ? { mode: action.mode } : {}) },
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
      const cause = kind === "failed" && f.code && RUN_CODES.includes(f.code as RunFailureCode) ? (f.code as RunFailureCode) : null;
      const run = state.run ? runLogReducer(state.run, { type: "end", status: kind, cause, arrival: action.arrival }) : null;
      const written = state.logTracks.filter(Boolean).length;
      const worked = didWork(state.run);
      const phase = waitPhase(state);
      // the copy table reads "no work" from a null phase and no songs
      const notice = runNotice("generate", f, { limited: action.limited, written, phase: worked ? phase : null });
      // a run that never got going (a cap, offline before the stream, a stop
      // in the first seconds) has nothing to keep: home, the Notice under
      // the composer
      if (!worked) return { ...state, run, error: notice, halted: null, errorTick: state.errorTick + 1 };
      return { ...state, run, error: null, halted: { kind, notice, written, phase, cause }, errorTick: state.errorTick + 1 };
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
// The headline is the step only, in plain words; the numbers are the counts
// line under it (2026-11-29, design spec §A.2). Worked out only from what the
// stream has reported: a step is never shown before its event arrives.
//
// `WaitPhase` is the coarse phase the halted Notice's copy reads (messages.ts:
// "searching" there means "work was done before any song"); its members stay
// as they are. `LiveStep` is the finer one the headline says, and it follows
// the chart's lanes (2026-11-29, T1: the old headline said "Searching
// Spotify" for the whole time before the first song, which was mostly the
// MODEL working — a 20s "search" over two 0.4s searches):
//   thinking   a model call is out
//   searching  Spotify searches are in flight
//   picking    neither is known (an older server with no model calls)

export type WaitPhase = "starting" | "seeding" | "searching" | "writing" | "checking";
export type LiveStep =
  | "starting"
  | "seeding"
  | "thinking"
  | "searching"
  | "picking"
  | "writing"
  | "checking"
  | "checked";

type Progress = Pick<GenerationState, "stage" | "logTracks"> & {
  // only the count is read: the run log's searches, or a list of queries
  searches?: readonly unknown[];
  searchCount?: number;
  // the run log's Spotify results at their true arrival. Not read since
  // 2026-11-29 (the counts follow the sleeve's shown marks); kept so an
  // older caller still type-checks
  checks?: readonly { resolved: boolean }[];
  submitted?: Submitted | null;
  finishing?: boolean;
  // the run's log: its model calls and the searches still in flight
  run?: RunLog | null;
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
const searchesOf = (p: Progress) => p.run?.searchCount ?? p.searchCount ?? p.searches?.length ?? 0;
const writtenOf = (p: Progress) => p.logTracks.filter(Boolean).length;
// the sleeve's ✓ marks as they are shown (paced, useGeneration): the counts
// say what the sleeve beside them says (S1: "Finished" over rows still
// reading "checking…" was two states at once)
const shownOf = (p: Progress) => p.logTracks.filter((t) => t && t.resolved !== undefined).length;
const missedOf = (p: Progress) => p.logTracks.filter((t) => t && t.resolved === false).length;

export function liveStep(p: Progress): LiveStep {
  const phase = waitPhase(p);
  if (phase === "checking" || p.finishing) {
    const written = writtenOf(p);
    return written > 0 && shownOf(p) >= written ? "checked" : "checking";
  }
  if (phase !== "searching") return phase;
  const run = p.run;
  if (!run) return "picking";
  if (run.searches.some((s) => s.doneAt === null && !s.outcome)) return "searching";
  if (openCall(run)) return "thinking";
  const calls = callsOf(run);
  const last = calls[calls.length - 1];
  // the few ms between a call's answer and its searches (or the next call)
  // keep the step that is about to follow
  if (last) return last.searches ? "searching" : "thinking";
  return "picking";
}

export function waitHeadline(p: Progress): string {
  const step = liveStep(p);
  // forward only: once Spotify's check has begun, a check that sends songs
  // back (the model writes again) never takes the headline back to
  // "Writing the card". Read off the run's own record, so it stays pure.
  // (Back to "Picking" can't happen: written songs are never cleared.)
  const checkBegun = p.run?.marks?.checkAt !== null && p.run?.marks?.checkAt !== undefined;
  if (checkBegun && step !== "checking" && step !== "checked" && step !== "starting" && step !== "seeding") return "Checking on Spotify";
  switch (step) {
    case "starting":
      // a playlist alone is a valid ask: then there is no prompt to read
      return p.submitted?.seed && !p.submitted.prompt ? "Reading your playlist" : "Reading your prompt";
    case "seeding":
      return "Reading your playlist";
    // 2026-11-29: the headline is level 1, read by a listener who knows
    // nothing about models, and it names the phase, not the round: thinking
    // and searching alternate several times while songs are picked, and a
    // headline that flipped with them changed 4-5 times in 15s. The live
    // line under it (plainRun.ts) says which of the two is happening now.
    case "thinking":
    case "searching":
    case "picking":
      return "Picking the songs";
    case "writing":
      return "Writing the card";
    case "checking":
      // "Checking on Spotify", not "each song": the 420px column
      return "Checking on Spotify";
    case "checked": {
      // the sleeve's marks are all down: say how many Spotify has
      const written = writtenOf(p);
      const found = written - missedOf(p);
      return found === written ? `All ${written} on Spotify` : `${found} of ${written} on Spotify`;
    }
  }
}

// "model call 2 · 7 searches · 3 of 8 written", then "8 written · 3 of 8
// checked · 1 unverified": each segment from the moment its fact exists.
// The checked count is the sleeve's shown marks, so the line and the sleeve
// beside it never disagree; the chart beside them keeps Spotify's true
// times, and its readout says the card shows them one at a time.
export function waitCounts(p: Progress): string {
  const n = searchesOf(p);
  const written = writtenOf(p);
  const step = liveStep(p);
  const calls = p.run ? callsOf(p.run) : [];
  const parts: string[] = [];
  if (step === "checking" || step === "checked") {
    if (n) parts.push(plural(n, "search", "searches"));
    parts.push(`${written} written`);
    parts.push(`${shownOf(p)} of ${written} checked`);
    const missed = missedOf(p);
    if (missed) parts.push(`${missed} unverified`);
    return parts.join(" · ");
  }
  if (calls.length) parts.push(`model call ${calls[calls.length - 1]!.n}`);
  if (n) parts.push(plural(n, "search", "searches"));
  if (written) parts.push(`${written} of ${Math.max(CARD_SLOTS, p.logTracks.length)} written`);
  if (!parts.length) return step === "seeding" ? "reading the playlist's songs" : "waiting for the model";
  return parts.join(" · ");
}

// The phone's log line (it has no status block, design spec §H): the step
// in the log's voice, the counts, and the clock — "searching Spotify · 3
// searches · 0:12".
export function phoneLogLine(p: Progress): string {
  const n = searchesOf(p);
  const written = writtenOf(p);
  const s = n ? ` · ${plural(n, "search", "searches")}` : "";
  switch (liveStep(p)) {
    case "starting":
      return p.submitted?.seed && !p.submitted.prompt ? "reading your playlist" : "reading your prompt";
    case "seeding":
      return "reading your playlist";
    case "thinking":
      return `the model is thinking${s}`;
    case "searching":
      return `searching Spotify${s}`;
    case "picking":
      return `picking the songs${s}`;
    case "writing":
      return `writing the card · ${written} of ${Math.max(CARD_SLOTS, p.logTracks.length)}`;
    case "checking":
    case "checked":
      return `checking on Spotify · ${shownOf(p)} of ${written}`;
  }
}
