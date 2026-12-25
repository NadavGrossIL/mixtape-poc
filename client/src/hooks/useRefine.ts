import { useReducer, useRef, useState } from "react";
import { type AdjustStreamEvent, type MixCard, type RunTrace, type Track } from "../types";
import { StreamDroppedError, readSSE } from "../sse";
import {
  type FailureCode,
  classifyRunFailure,
  noStreamErrors,
  noteStreamError,
  responseFailure,
  streamFailure,
} from "../runFailure";
import { canRedo, canUndo, refineIdle, refineRun } from "../refineRun";
import { changedTrackIds, positionsOf, trackId, type ReplacedSong } from "../card";
import { newRunLog, runLogReducer, streamLogEvent, type RunLog, type RunLogEvent } from "../runLog";
import { runNotice, takeNotice } from "../messages";
import { track } from "../analytics";

// Second-chance refine: the refine box's text, the refine run (its stage,
// progress log and notice; refineRun.ts) and its abort controller, plus the
// per-track ↻ swap, which sends its row's position through the same run.
// RefinePanel is its UI and takes the whole return value. The card stays
// App's: the run reads this render's card and hands the merged one to
// `onCard`. `blocked` is the other runs' half of the guard (a mixtape
// being made or saved); generate and "make another one" call `reset`.
//
// Since 2026-11-29 each run also keeps a RunLog (runLog.ts) on the run's one
// clock, fed from the stream as useGeneration feeds its own, so the record
// panel draws the refine live as "Take N · running" and keeps it as a take
// when it goes through (`onTake`). A stopped or failed refine changed
// nothing and is not kept. Take numbers are App's (`take`: the one this run
// would be, `currentTake`: the one on the card it was sent).
export type Refine = ReturnType<typeof useRefine>;

// one empty list each, so a card with nothing new gets the same props every render
const NO_IDS: string[] = [];
const NO_POSITIONS: number[] = [];
const NO_REPLACED: ReplacedSong[] = [];

export type TakeEvent =
  | { type: "refined"; run: RunLog; parent: number; before: MixCard; after: MixCard }
  | { type: "undone"; take: number; backTo: number }
  | { type: "redone"; take: number };

export default function useRefine({
  card,
  blocked,
  announce,
  onCard,
  onTake = () => {},
  take = 2,
  currentTake = 1,
  limited = true,
}: {
  card: MixCard | null;
  blocked: boolean;
  announce: (line: string) => void;
  onCard: (card: MixCard) => void;
  onTake?: (e: TakeEvent) => void;
  // the number the next take would get, and the take on the card now
  take?: number;
  currentTake?: number;
  // the visitor has daily allowances: a stop or an undo says it still counts
  limited?: boolean;
}) {
  // second-chance refine — same real-SSE discipline as generate
  const [state, dispatch] = useReducer(refineRun, refineIdle);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // which row a ↻ replace is for, so that row (not just the whole card)
  // shows the work; null for a typed refine
  const [swapping, setSwapping] = useState<number | null>(null);
  // the run in flight, observed (runLog.ts); a ref mirrors it so the run's
  // end can hand the finished log on without waiting for a render
  const [run, setRun] = useState<RunLog | null>(null);
  const runRef = useRef<RunLog | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  // bumped when an outcome replaces the control under the pointer (Undo →
  // Redo and back): the outcome notice takes focus, not <body>
  const [outcomeTick, setOutcomeTick] = useState(0);

  // Send the current card + an adjustment instruction, stream the diff,
  // swap in the merged card. One pipeline serves both the refine box and
  // the per-track ↻ swap buttons.
  const refine = async (instruction?: string, kind: "typed" | "swap" = "typed", position?: number) => {
    const theInstruction = (instruction ?? state.text).trim();
    if (!card || state.adjusting || blocked) return;
    if (!theInstruction) {
      inputRef.current?.focus();
      return;
    }
    const runKind = kind === "swap" ? "replace" : "refine";
    const thisTake = take;
    const parent = currentTake;
    dispatch({ type: "started" });
    announce(kind === "swap" ? "Replacing the song." : "Changing the mixtape.");
    track("refine_requested", { kind });
    let changeCount = 0;
    const controller = new AbortController();
    abortRef.current = controller;
    // one clock (runLog.ts): the origin taken just before the request
    const origin = performance.now();
    const arrival = () => performance.now() - origin;
    runRef.current = newRunLog(runKind, thisTake, kind === "swap" ? "" : theInstruction);
    setRun(runRef.current);
    setStartedAt(origin);
    const log = (e: RunLogEvent) => {
      if (!runRef.current) return;
      runRef.current = runLogReducer(runRef.current, e);
      setRun(runRef.current);
    };
    let trace = null as RunTrace | null;
    try {
      const response = await fetch("/api/adjust/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // `kind` picks which daily allowance the server spends
        // (server/runCaps.ts): the ↻ replace button has its own.
        // `position`, the row to replace, is what makes the server change
        // that row and no other; a typed refine has none
        body: JSON.stringify({
          card,
          adjustment: theInstruction,
          kind: runKind,
          position,
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const data: { error?: string; code?: FailureCode } = await response.json().catch(() => ({}));
        throw responseFailure(response.status, data, "adjust failed");
      }
      // widened initializer: the assignment happens inside the readSSE
      // callback, which TS's control-flow analysis can't see
      let doneCard = null as MixCard | null;
      const streamErrors = noStreamErrors();
      await readSSE<AdjustStreamEvent>(response, (event, data) => {
        if (event === "adjusting") {
          dispatch({ type: "stage", stage: "adjusting" });
          log({ type: "curating", arrival: arrival() });
        } else if (event === "round" || event === "rounded" || event === "search" || event === "searched") {
          // the model's calls and the searches, with their server times: one
          // mapping with useGeneration's (runLog.ts streamLogEvent), so a live
          // refine draws its model lane as it runs, not only at `done`
          const e = streamLogEvent(event, data, arrival());
          if (e) log(e);
        } else if (event === "change") {
          changeCount++;
          dispatch({
            type: "change",
            line: { index: data.index, artist: data.artist, title: data.title },
          });
          log({ type: "write", index: data.index, artist: data.artist, title: data.title, arrival: arrival() });
        } else if (event === "adjusted") {
          dispatch({ type: "stage", stage: "resolving" });
          log({ type: "checking", rounds: data?.rounds, arrival: arrival() });
          announce("Checking the new songs on Spotify.");
        } else if (event === "resolved") {
          dispatch({ type: "resolved", index: data.index, resolved: data.resolved });
          log({ type: "check", index: data.index, resolved: data.resolved, arrival: arrival() });
        } else if (event === "done") {
          doneCard = data?.card ?? null;
          trace = data?.trace ?? null;
        } else if (event === "error") {
          noteStreamError(streamErrors, data, "adjust failed");
        }
      });
      const streamError = streamFailure(streamErrors);
      if (streamError) throw streamError;
      if (!doneCard?.tracks?.length) throw new StreamDroppedError();
      log({ type: "end", status: "done", trace, arrival: arrival() });
      // every row's key, not only the changed ones: trace.tracks is indexed
      // by place on the card
      log({ type: "keys", keys: doneCard.tracks.map(trackId) });
      const finished = runRef.current!;
      const positions = positionsOf(doneCard, changedTrackIds(card, doneCard));
      const said =
        kind === "swap"
          ? takeNotice({ kind: "replaced", take: thisTake, positions })
          : positions.length
            ? takeNotice({ kind: "changed", take: thisTake, positions })
            : takeNotice({ kind: "words", take: thisTake });
      announce(said.title);
      track("refine_done", { kind, changes: changeCount });
      onCard(doneCard);
      onTake({ type: "refined", run: finished, parent, before: card, after: doneCard });
      // `card` is this render's card, the one sent: kept as is for undo
      dispatch({
        type: "succeeded",
        before: card,
        after: doneCard,
        typed: kind === "typed",
        take: thisTake,
        parentTake: parent,
      });
    } catch (e) {
      const failure = classifyRunFailure(e, navigator.onLine);
      track(failure.kind === "aborted" ? "refine_stopped" : "refine_failed", { kind, reason: failure.kind });
      log({ type: "end", status: failure.kind === "aborted" ? "stopped" : "failed", arrival: arrival() });
      if (failure.kind === "fault") console.error(e);
      // one cause, one action, the card unchanged said once (messages.ts);
      // announced here once, since the Notice has no live role
      const notice = runNotice(runKind, failure, { limited, written: 0, phase: null });
      dispatch({ type: "failed", error: notice });
      announce(notice.title + (notice.body ? " " + notice.body : ""));
    } finally {
      abortRef.current = null;
      setSwapping(null);
      // a refine that didn't go through is not a take: its live tab goes
      runRef.current = null;
      setRun(null);
      setStartedAt(null);
      dispatch({ type: "finished" });
    }
  };

  // Per-track replace: the row's position, through the same refine pipeline.
  // The sentence is for the server's log and runs book (the model is told the
  // position, not this); it names Spotify's own title, never the display
  // title (displayTitle.ts).
  const swap = (i: number, t: Track) => {
    if (!card || state.adjusting || blocked) return;
    setSwapping(i);
    return refine(
      `Replace track ${i + 1} (${t.artist} — ${t.title}) with a different track that fits the mixtape. Keep every other track exactly as it is.`,
      "swap",
      i
    );
  };

  // The last refine, as the card shows it. `fresh` marks its songs "new";
  // `changedAt` is where they sit now, for the line under the refine box.
  const changed = state.outcome?.kind === "changed" ? state.outcome : null;
  const undoneOutcome = state.outcome?.kind === "undone" ? state.outcome : null;
  const fresh = changed?.ids ?? NO_IDS;
  const changedAt = card && changed ? positionsOf(card, changed.ids) : NO_POSITIONS;
  const undoable = canUndo(state, card) && !blocked;
  const redoable = canRedo(state, card) && !blocked;

  // One level of undo (refineRun.ts canUndo says when): the card the last
  // typed refine was sent goes back on screen, the very object, so its
  // threadId and every track's ref go with it to the next refine or save.
  const undo = () => {
    if (!undoable || !state.previous || !changed) return;
    onCard(state.previous);
    dispatch({ type: "undone" });
    onTake({ type: "undone", take: changed.take, backTo: changed.parentTake });
    setOutcomeTick((n) => n + 1);
    announce(`Back to take ${changed.parentTake}.`);
    track("refine_undone");
  };

  // and one of redo (canRedo): the refine's own result, the very object
  const redo = () => {
    if (!redoable || !undoneOutcome) return;
    onCard(undoneOutcome.redo);
    dispatch({ type: "redone" });
    onTake({ type: "redone", take: undoneOutcome.take });
    setOutcomeTick((n) => n + 1);
    announce(`Take ${undoneOutcome.take} is back.`);
    track("refine_redone");
  };

  return {
    fresh,
    // what each new song replaced, for its row's "was:" line
    replaced: changed?.replaced ?? NO_REPLACED,
    changedAt,
    // the last outcome (refineRun.ts): changed (maybe redone) or undone
    outcome: state.outcome,
    // the card before the last refine that went through (refineRun.ts)
    previous: state.previous,
    undoable,
    undo,
    redoable,
    redo,
    outcomeTick,
    // the last refine went through (it may have changed only the words)
    changed: Boolean(changed),
    text: state.text,
    setText: (text: string) => dispatch({ type: "textChanged", text }),
    adjusting: state.adjusting,
    swapping,
    stage: state.stage,
    log: state.log,
    // the run in flight, observed; null when none is
    run,
    startedAt,
    error: state.error,
    errorTick: state.errorTick,
    inputRef,
    refine,
    swap,
    stop: () => {
      abortRef.current?.abort();
    },
    reset: () => dispatch({ type: "reset" }),
    // another take's card went on screen ("Use take N", App): the last
    // refine's outcome and undo/redo are about a card no longer shown
    leave: () => dispatch({ type: "left" }),
  };
}
