import { useReducer, useRef } from "react";
import { type GenerateStreamEvent, type MixCard, type Playlist } from "../types";
import { StreamDroppedError, readSSE } from "../sse";
import { verifiedCount } from "../card";
import {
  classifyRunFailure,
  noStreamErrors,
  noteStreamError,
  responseFailure,
  streamFailure,
} from "../runFailure";
import { generationIdle, generationRun, runTiming } from "../generationRun";
import { track } from "../analytics";

// Making a mixtape: the generate run (its stage, progress log, seed being
// read, error and failure tick; generationRun.ts) and its abort
// controller. The prompt, the hint, the armed seed and the card stay App's.
// The run reads this render's prompt and seed; `onStart` is called after
// the guards and before the request (App clears the last card, save and
// refine there), `onSeedNamed` when the `seeding`
// event names the playlist, and `onCard` with the finished card. A failed
// or stopped run calls neither of the last two, so the seed stays armed.
// The "not while refining" half of the guard is App's (onGenerate).
export default function useGeneration({
  prompt,
  seed,
  mode,
  announce,
  setHint,
  focusPrompt,
  onStart,
  onCard,
  onSeedNamed,
}: {
  prompt: string;
  seed: Playlist | null;
  // the Mixtape · Jam toggle at the moment of the request ("mix" whenever
  // the toggle is hidden). Goes into the body and the requested event; the
  // card that comes back carries its own mode from then on.
  mode: "mix" | "jam";
  announce: (line: string) => void;
  setHint: (hint: string | null) => void;
  focusPrompt: () => void;
  onStart: () => void;
  onCard: (card: MixCard) => void;
  onSeedNamed: (name: string) => void;
}) {
  const [state, dispatch] = useReducer(generationRun, generationIdle);
  const abortRef = useRef<AbortController | null>(null);

  const generate = async (p?: string) => {
    const thePrompt = (p ?? prompt).trim();
    if (state.loading) return;
    // a seed playlist alone is a valid ask ("just like this one")
    if (!thePrompt && !seed) {
      setHint(
        "Type a vibe first — a mood, a moment, an era — or start from a playlist."
      );
      focusPrompt();
      return;
    }
    // everything from here to the fetch is synchronous, so App's resets
    // and the run's start land in one render
    onStart();
    // what is sent, kept with the run: the waiting sleeve prints it, not the
    // composer, which stays editable while the run goes (2026-11-29)
    // `at` on the actions that mark a phase: the run's timeline (runTiming),
    // timed here so the reducer stays pure (2026-11-29)
    dispatch({ type: "started", prompt: thePrompt, seed: seed?.name ?? null, at: performance.now() });
    let delivered = false;
    const startedAt = Date.now();
    // Each song's Spotify result is shown a beat after the one before, and
    // the card waits for the last of them (2026-11-29). Live, all eight
    // results land within ~100ms of each other and the card follows at once:
    // the sleeve's "✓ on Spotify" marks, the one place the check is shown,
    // were on screen for no frame at all. Nothing is invented: every mark is
    // the server's own result, shown in order, at most ~2s late in a run of
    // 25–50s. The timeline's end is taken before the wait (endedAt), so the
    // receipt reports the run and not the reveal. Not under reduced motion,
    // and a stopped run drops what is still queued.
    const paced = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const REVEAL_STEP = 170;
    const REVEAL_HOLD = 650;
    let revealAt = 0;
    let endedAt: number | null = null;
    const reveals: number[] = [];
    const reveal = (show: () => void) => {
      if (!paced) return show();
      const now = performance.now();
      revealAt = Math.max(now, revealAt + REVEAL_STEP);
      reveals.push(window.setTimeout(show, revealAt - now));
    };
    // the prompt's length, never its text (analytics.ts). No typed-vs-chip
    // flag: a chip only fills the box (App's pickPrompt), so every run
    // arrives here the same way; the chip click itself is autocaptured.
    track("mixtape_requested", {
      prompt_length: thePrompt.length,
      seeded: Boolean(seed),
      mode,
    });
    announce("Making your mixtape.");
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const response = await fetch("/api/generate/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: thePrompt,
          mode,
          ...(seed
            ? { seed: { id: seed.id, name: seed.name } }
            : {}),
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const data: { error?: string } = await response.json().catch(() => ({}));
        throw responseFailure(response.status, data, "generate failed");
      }
      // widened initializer: the assignment happens inside the readSSE
      // callback, which TS's control-flow analysis can't see
      let doneCard = null as MixCard | null;
      const streamErrors = noStreamErrors();
      let searched = false;
      await readSSE<GenerateStreamEvent>(response, (event, data) => {
        if (event === "seeding") {
          // a pasted seed learns its real name from the server
          const name = data?.name;
          dispatch({ type: "seeding", name });
          if (name) onSeedNamed(name);
          announce("Reading your playlist.");
        } else if (event === "curating") {
          dispatch({ type: "stage", stage: "curating", at: performance.now() });
          announce("Picking the songs.");
        } else if (event === "search") {
          // said once: the live region narrates milestones, never each line
          if (!searched) announce("Looking songs up on Spotify.");
          searched = true;
          dispatch({ type: "search", query: data.query });
        } else if (event === "track") {
          dispatch({
            type: "track",
            index: data.index,
            artist: data.artist,
            title: data.title,
            at: performance.now(),
          });
        } else if (event === "curated") {
          dispatch({ type: "stage", stage: "resolving", at: performance.now() });
          announce("Checking each song on Spotify.");
        } else if (event === "resolving") {
          // one song going to Spotify: the sleeve marks it, and only it
          if (data) dispatch({ type: "checking", index: data.index });
        } else if (event === "resolved") {
          reveal(() =>
            dispatch({ type: "resolved", index: data.index, resolved: data.resolved })
          );
        } else if (event === "done") {
          doneCard = data?.card ?? null;
        } else if (event === "error") {
          noteStreamError(streamErrors, data, "generate failed");
        }
      });
      const streamError = streamFailure(streamErrors);
      if (streamError) throw streamError;
      if (!doneCard?.tracks?.length) throw new StreamDroppedError();
      endedAt = performance.now();
      const wait = revealAt - endedAt;
      if (paced && wait > -REVEAL_HOLD) {
        await new Promise((r) => window.setTimeout(r, Math.max(0, wait) + REVEAL_HOLD));
        // Stop pressed during the reveal is still a stop
        if (controller.signal.aborted) throw new DOMException("stopped", "AbortError");
      }
      const verified = verifiedCount(doneCard.tracks);
      announce(
        `Mixtape ready: ${doneCard.tracks.length} tracks, ${verified} verified on Spotify.`
      );
      track("mixtape_generated", {
        tracks: doneCard.tracks.length,
        verified,
        seeded: Boolean(seed),
        seconds: Math.round((Date.now() - startedAt) / 1000),
      });
      delivered = true;
      onCard(doneCard);
    } catch (e) {
      // worded and announced apart from refine's on purpose: generate
      // announces a cap and a plain error
      const failure = classifyRunFailure(e, navigator.onLine);
      track(failure.kind === "aborted" ? "mixtape_stopped" : "mixtape_failed", {
        kind: failure.kind,
        seconds: Math.round((Date.now() - startedAt) / 1000),
      });
      switch (failure.kind) {
        case "aborted":
          announce("Stopped.");
          break;
        case "cap":
          dispatch({
            type: "failed",
            error: { message: failure.error.message, detail: failure.error.detail, booked: true },
          });
          announce(failure.error.message);
          break;
        case "offline":
          // the visitor's connection, not the curator: no "that's on us", and
          // no detail line — the browser's "Failed to fetch" helps nobody
          dispatch({
            type: "failed",
            error: {
              message: "you look offline — check your connection and try the same prompt again.",
              detail: null,
              booked: false,
            },
          });
          break;
        case "dropped":
          dispatch({
            type: "failed",
            error: {
              message: "the connection dropped mid-run — try the same prompt again.",
              detail: null,
              booked: false,
            },
          });
          break;
        case "plain":
          dispatch({
            type: "failed",
            error: { message: failure.error.message, detail: failure.error.detail, booked: false },
          });
          announce(failure.error.message);
          break;
        case "fault":
          console.error(e);
          dispatch({
            type: "failed",
            error: {
              message: "The curator dropped the needle — that’s on us. Try the same prompt again.",
              detail: e instanceof Error ? e.message : String(e),
              booked: false,
            },
          });
          break;
      }
    } finally {
      abortRef.current = null;
      reveals.forEach((id) => window.clearTimeout(id));
      dispatch({ type: "finished", ok: delivered, at: endedAt ?? performance.now() });
    }
  };

  return {
    loading: state.loading,
    stage: state.stage,
    logTracks: state.logTracks,
    searches: state.searches,
    // the prompt and seed name this run sent; null before the first run
    submitted: state.submitted,
    error: state.error,
    errorTick: state.errorTick,
    // how long the last run spent searching, writing and checking; null
    // until a run delivers its card, and again from the next start
    timing: runTiming(state),
    generate,
    stop: () => {
      abortRef.current?.abort();
    },
  };
}
