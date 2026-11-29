import { useEffect, useReducer, useRef } from "react";
import { type GenerateStreamEvent, type MixCard, type Playlist, type RunTrace } from "../types";
import { StreamDroppedError, readSSE } from "../sse";
import { trackId, verifiedCount } from "../card";
import {
  type FailureCode,
  classifyRunFailure,
  noStreamErrors,
  noteStreamError,
  responseFailure,
  streamFailure,
} from "../runFailure";
import { generationIdle, generationRun, type GenerationHalted } from "../generationRun";
import { type RunLog, type RunLogEvent, streamLogEvent } from "../runLog";
import type { NoticeContent } from "../messages";
import { withViewTransition } from "../viewTransition";
import { track } from "../analytics";

// Making a mixtape: the generate run (its stage, the sleeve's rows, the run's
// log on one clock, how it ended; generationRun.ts) and its abort controller.
// The prompt, the hint, the armed seed and the card stay App's. The run reads
// this render's prompt and seed; `onStart` is called after the guards and
// before the request (App clears the last card, save and refine there),
// `onSeedNamed` when the `seeding` event names the playlist, and `onCard`
// with the finished card. A failed or stopped run calls neither of the last
// two, so the seed stays armed.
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
  limited = true,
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
  // the visitor has daily allowances (everyone but the owner): the halted
  // and stopped notices say what counts toward today's (messages.ts)
  limited?: boolean;
}) {
  const [state, dispatch] = useReducer(generationRun, generationIdle);
  const abortRef = useRef<AbortController | null>(null);
  // Two clicks must never start two counted runs. With the home → wait view
  // transition the start's state update lands a frame later, so `loading`
  // can still read false for a second click: this ref can't (2026-11-29).
  const runningRef = useRef(false);
  // `done` arrived: the run is finished and counted; STOP does nothing now
  const finishingRef = useRef(false);

  const generate = async (p?: string) => {
    const thePrompt = (p ?? prompt).trim();
    if (state.loading) return;
    // a seed playlist alone is a valid ask ("just like this one")
    if (!thePrompt && !seed) {
      setHint("Type a mood, a moment or an era first — or start from a playlist.");
      focusPrompt();
      return;
    }
    if (runningRef.current) return;
    runningRef.current = true;
    finishingRef.current = false;
    const sleeve = mode !== "jam";
    const from = state.halted ? "halted" : "home";
    // The run's one clock starts here, just before the fetch (runLog.ts):
    // every event is placed by its arrival on it, and the server's `at`.
    const t0 = performance.now();
    const arrival = () => performance.now() - t0;
    const log = (event: RunLogEvent) => dispatch({ type: "log", event });
    // everything from here to the fetch is synchronous, so App's resets
    // and the run's start land in one render (one view-transition frame)
    const begun = withViewTransition(
      "start",
      () => {
        onStart();
        // what is sent, kept with the run: the waiting sleeve prints it, not
        // the composer, which stays editable while the run goes
        dispatch({ type: "started", prompt: thePrompt, seed: seed?.name ?? null, at: t0, mode });
      },
      { sleeve, from }
    );
    let delivered = false;
    let doneCard = null as MixCard | null;
    const wallStart = Date.now();
    // Each song's Spotify result is shown a beat after the one before, and
    // the card waits for the last of them (2026-11-29). Live, all eight
    // results land within ~100ms of each other and the card follows at once:
    // the sleeve's "✓ on Spotify" marks, the one place the check is shown,
    // were on screen for no frame at all. Nothing is invented: every mark is
    // the server's own result, shown in order, at most ~2s late in a run of
    // 25–50s. The run's log takes each check at its TRUE arrival, and its
    // end at `done` — before this wait — so the trace and the total report
    // the run, not the reveal (the trace's readout says the pacing in words).
    // Not under reduced motion, and a halted run drops what is still queued:
    // it was never shown, so it is not claimed.
    const paced = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const REVEAL_STEP = 170;
    const REVEAL_HOLD = 650;
    let revealAt = 0;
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
          ...(seed ? { seed: { id: seed.id, name: seed.name } } : {}),
        }),
        signal: controller.signal,
      });
      // nothing the response says may land before the run's start has
      // (viewTransition.ts): the fetch is not held back for it, only this
      await begun;
      if (!response.ok) {
        // the refusal's `code` rides on the error (runFailure.ts), so the
        // Notice is worded from it (messages.ts)
        const data: { error?: string; code?: FailureCode } = await response.json().catch(() => ({}));
        throw responseFailure(response.status, data, "generate failed");
      }
      const streamErrors = noStreamErrors();
      let searched = false;
      let trace: RunTrace | null = null;
      await readSSE<GenerateStreamEvent>(response, (event, data) => {
        if (event === "seeding") {
          // a pasted seed learns its real name from the server
          const name = data?.name;
          dispatch({ type: "seeding", name });
          log({ type: "seeding", arrival: arrival() });
          if (name) onSeedNamed(name);
          announce("Reading your playlist.");
        } else if (event === "curating") {
          dispatch({ type: "stage", stage: "curating" });
          log({ type: "curating", arrival: arrival() });
          announce("Picking the songs.");
        } else if (event === "round" || event === "rounded" || event === "searched") {
          // the model's calls and Spotify's answers, with their server times
          const e = streamLogEvent(event, data, arrival());
          if (e) log(e);
        } else if (event === "search") {
          // said once: the live region narrates milestones, never each line
          if (!searched) announce("Looking songs up on Spotify.");
          searched = true;
          const e = streamLogEvent(event, data, arrival());
          if (e) log(e);
        } else if (event === "track") {
          dispatch({ type: "track", index: data.index, artist: data.artist, title: data.title });
          log({ type: "write", index: data.index, artist: data.artist, title: data.title, arrival: arrival() });
        } else if (event === "curated") {
          dispatch({ type: "stage", stage: "resolving" });
          log({ type: "checking", rounds: data?.rounds, arrival: arrival() });
          announce("Checking each song on Spotify.");
        } else if (event === "resolving") {
          // one song going to Spotify: the sleeve marks it, and only it
          if (data) dispatch({ type: "checking", index: data.index });
        } else if (event === "resolved") {
          // the log at Spotify's real time; the sleeve a beat apart
          log({ type: "check", index: data.index, resolved: data.resolved, arrival: arrival() });
          reveal(() => dispatch({ type: "resolved", index: data.index, resolved: data.resolved }));
        } else if (event === "done") {
          doneCard = data?.card ?? null;
          trace = data?.trace ?? null;
          if (doneCard?.tracks?.length) {
            // The run is finished at this instant: the clock freezes and the
            // total is this "now" (one clock). STOP goes away from here.
            finishingRef.current = true;
            log({ type: "end", status: "done", trace, arrival: arrival() });
            log({ type: "keys", keys: doneCard.tracks.map(trackId) });
            dispatch({ type: "done" });
          }
        } else if (event === "error") {
          noteStreamError(streamErrors, data, "generate failed");
        }
      });
      // A finished card is delivered whatever came after it (2026-11-29, S5:
      // an `error` after `done` threw a finished, counted card away)
      const card = doneCard as MixCard | null;
      const streamError = streamFailure(streamErrors);
      if (streamError && !card?.tracks?.length) throw streamError;
      if (!card?.tracks?.length) throw new StreamDroppedError();
      const wait = revealAt - performance.now();
      if (paced && wait > -REVEAL_HOLD) {
        await new Promise((r) => window.setTimeout(r, Math.max(0, wait) + REVEAL_HOLD));
      }
      const verified = verifiedCount(card.tracks);
      announce(`Mixtape ready: ${card.tracks.length} tracks, ${verified} verified on Spotify.`);
      track("mixtape_generated", {
        tracks: card.tracks.length,
        verified,
        seeded: Boolean(seed),
        seconds: Math.round((Date.now() - wallStart) / 1000),
      });
      delivered = true;
      // the card lands where the sleeve was; the panel moves down under it
      withViewTransition(
        "land",
        () => {
          onCard(card);
          dispatch({ type: "finished", ok: true });
        },
        { sleeve, from: "wait" }
      );
    } catch (e) {
      await begun;
      const failure = classifyRunFailure(e, navigator.onLine);
      track(failure.kind === "aborted" ? "mixtape_stopped" : "mixtape_failed", {
        kind: failure.kind,
        seconds: Math.round((Date.now() - wallStart) / 1000),
      });
      if (failure.kind === "fault") console.error(e);
      // queued ✓ marks were never shown: a halted sleeve doesn't claim them
      reveals.forEach((id) => window.clearTimeout(id));
      dispatch({ type: "failed", failure, limited, arrival: arrival() });
    } finally {
      abortRef.current = null;
      reveals.forEach((id) => window.clearTimeout(id));
      if (!delivered) dispatch({ type: "finished", ok: false });
      runningRef.current = false;
      finishingRef.current = false;
    }
  };

  // the notice a failure produced is announced once, here, by the screen
  // that shows it (App's single polite live region; Notice has no live role)
  const notice = state.halted?.notice ?? state.error;
  useEffect(() => {
    if (!state.errorTick || !notice) return;
    announce([notice.title, notice.body].filter(Boolean).join(" "));
    // once per failure: the tick, not the words, says a new one landed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.errorTick]);

  const run: RunLog | null = state.run;
  const halted: GenerationHalted | null = state.loading ? null : state.halted;
  const error: NoticeContent | null = state.error;
  return {
    loading: state.loading,
    stage: state.stage,
    logTracks: state.logTracks,
    // the queries asked so far, oldest first, repeats kept (the run log's)
    searches: run ? run.searches.map((s) => s.query) : [],
    // the prompt and seed name this run sent; null before the first run
    submitted: state.submitted,
    // the current/last generate run: live, halted, or the one that made take 1
    run,
    // performance.now() origin of the run's clock
    startedAt: state.startedAt,
    // `done` arrived, the paced reveal is going (STOP disabled)
    finishing: state.finishing,
    halted,
    // a failure or stop with no work to keep, shown on home
    error,
    errorTick: state.errorTick,
    generate,
    stop: () => {
      // after `done` the run is finished and counted: nothing to stop
      if (finishingRef.current) return;
      abortRef.current?.abort();
    },
    // start over / put the notice away
    dismiss: () => dispatch({ type: "dismiss" }),
  };
}
