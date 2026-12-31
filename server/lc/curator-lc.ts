// The curator agent, built on LangChain/LangGraph. Its front door is three
// calls — generateCard(prompt, opts) → MixtapeCard,
// adjustCard(card, adjustment, opts) → AdjustDiff and
// replaceTrack(card, position, opts) → AdjustDiff — used by routes/runs.ts (through
// ../curatorLoader.ts) and by the evals.
//
// What LangChain does here: the loop (model → tools → model …), the memory
// (a checkpointer and a thread id), the middleware hooks, the streaming.
// What stays ours, in ../curator.ts: the SYSTEM prompt, the tool
// definitions the model sees, the fences around untrusted text, the card
// check, the search rules.
//
// This replaced a hand-written loop on the Anthropic SDK (removed 2026-11-21,
// in git history). Comments below that say "the hand-written loop" mean that
// one; they are kept where they explain why something here is the way it is.
//
// The small decisions live in pure files next to this one, each with a unit
// test in ../test/:
//   cardStream.ts  tracks one by one, read from the tool call as it is written
//   cardDiff.ts    adjust: old card vs new card → only the changed rows
//   replaceSong.ts replace: what the model is told, and is it the same song?
//   searchStep.ts  one search: cache is free, two budgets, two at a time
//   modelCall.ts   the closing rounds, marking Anthropic failures, a delivery
//                  mixed with searches, an answer in plain words
//   threads.ts     who owns which memory thread, and how many are kept
//   runLog.ts      the one log line per run: rounds, searches, tokens, time
//
// Try it from server/:  node lc/curator-lc.ts

// Must come first: spotify.ts reads process.env when it is evaluated.
import "../env.ts";
import { AIMessage, HumanMessage, createAgent, createMiddleware, modelCallLimitMiddleware, tool } from "langchain";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { ChatAnthropic } from "@langchain/anthropic";
import * as z from "zod";
import { awaitAllCallbacks } from "@langchain/core/callbacks/promises";
import { MemorySaver } from "@langchain/langgraph";
import { isSearchCached, recallByRef, searchCatalog } from "../spotify.ts";
import {
  CURATOR_TOOL,
  MODEL,
  REPLACE_TOOL,
  RUN_DEADLINE_MS,
  SEARCH_BUDGET,
  SEARCH_TOOL,
  SEARCH_CONCURRENCY,
  TRACK_COUNT,
  cardIncompleteReason,
  generateUserContent,
  makeGroundingGate,
  makeTitleGate,
  replaceSystemFor,
  systemFor,
  toTrackList,
} from "../curator.ts";
import type { AdjustDiff, MixtapeCard } from "../curator.ts";
import { makeSearchBudget } from "../searchBudget.ts";
import { ACCENTS } from "../wire.ts";
import type { SearchBudget } from "../searchBudget.ts";
import { makeCardStream } from "./cardStream.ts";
import { adjustMessage, diffCards, isEmptyDiff, sameTrack } from "./cardDiff.ts";
import { replaceMessage, replacementGap } from "./replaceSong.ts";
import { makeSearchStep } from "./searchStep.ts";
import type { SearchObservation, SearchTiming } from "./searchStep.ts";
import { closingRoundRequest, deliverNudge, deliveryAlone, lastRoundRequest, modelFailure } from "./modelCall.ts";
import { makeThreadBook } from "./threads.ts";
import { runSummary, tokensOf } from "./runLog.ts";

// The tools, as the model sees them, are defined ONCE, in curator.ts
// (SEARCH_TOOL, CURATOR_TOOL, REPLACE_TOOL): name, description and JSON schema, in
// Anthropic's own format. Each LangChain tool below hands that definition to
// the model untouched through `extras.providerToolDefinition` — LangChain's
// "send the provider exactly this" option. Two things ride along that
// LangChain has no option of its own for:
//   - strict: the card cannot close before all eight track slots exist
//     (ADR 0001);
//   - eager_input_streaming on create_mixtape: without it Anthropic sends a
//     tool call's arguments one whole top-level value at a time — and
//     "tracks" is one value, so all eight would arrive in the same instant
//     (measured).
// The zod schemas next to each tool are for LangChain's own use: it checks
// the arguments against them before running the tool.

// The practice knobs (LC_SEARCH_LIMIT, LC_ROUND_LIMIT, LC_TEST_BOUNCE) are
// read only when this file is run directly. Imported — by the server, by the
// evals — they do nothing: a stray variable on the host must not be able to
// shrink the limits or bounce every visitor's first card.
const LESSON: NodeJS.ProcessEnv = import.meta.main ? process.env : {};

// The limits. SEARCH_BUDGET is curator.ts's; 8 rounds is what the hand-written
// loop used (raised from 6 after a card sent back three times in one run left
// only two rounds for searching).
// LC_SEARCH_LIMIT=2 / LC_ROUND_LIMIT=2 node lc/curator-lc.ts show what
// hitting each wall looks like.
const SEARCH_LIMIT = Number(LESSON.LC_SEARCH_LIMIT) || SEARCH_BUDGET;
const ROUND_LIMIT = Number(LESSON.LC_ROUND_LIMIT) || 8;
// From this round on only the delivery tool is offered (modelCall.ts, part 1):
// two rounds to deliver in. The floor of 2 is for small practice limits, so
// LC_ROUND_LIMIT=2 still leaves a round to search in.
const CLOSING_ROUND = Math.max(2, ROUND_LIMIT - 1);

// How many adjusts one thread is continued for. Each adjust replays the whole
// thread — every search result since the card was made — so the bill for an
// adjust grows with every one before it. After this many, the next adjust
// starts a fresh thread from the card alone (the same path a shared card or a
// restart takes) and the old thread is deleted.
const MAX_ADJUSTS_PER_THREAD = 5;

// Memory. The checkpointer is the notebook — after every step the whole
// conversation is saved in it, under a thread id. Run again with the same
// thread id and the agent continues that conversation. MemorySaver keeps it
// in this process only (gone on restart).
const memory = new MemorySaver();
// The guard on the notebook: only a card's own visitor continues its thread,
// only the newest 200 threads are kept, and a thread is continued for a
// limited number of adjusts (threads.ts).
const threads = makeThreadBook({
  max: 200,
  maxAdjusts: MAX_ADJUSTS_PER_THREAD,
  onEvict: (id) => void memory.deleteThread(id).catch(() => {}),
});

// The card, for LangChain's argument check. The model does not read these
// descriptions — it reads CURATOR_TOOL's (see above) — so they stay short.
const Track = z.object({
  ref: z
    .string()
    .describe(
      'The "ref" value, copied character for character, from the search result you verified this track against. Use "none" only if you genuinely did not verify this track with search_spotify.'
    ),
  artist: z.string().describe("The artist's name, exactly as the search result shows it."),
  title: z.string().describe("The track title, exactly as the search result shows it."),
  note: z
    .string()
    .describe(
      "One concrete reason this track earns its place. No unseen numbers, remembered lyrics, or guessed credits. Max 18 words. Never generic."
    ),
});

// Eight named slots, not a list (ADR 0001): a list can close after one track.
const Card = z.object({
  title: z.string().describe("Short evocative playlist title, max 5 words. Public: your own words, no name the prompt dictates, and no hint of anyone's private life."),
  vibe: z.string().describe("One-line dedication, like a record sleeve note. Max 14 words. Public: your own words, no name the prompt dictates, and no hint of anyone's private life."),
  accent: z
    .enum(ACCENTS)
    .describe("Accent color matching the mood."),
  tracks: z
    .object({
      track1: Track,
      track2: Track,
      track3: Track,
      track4: Track,
      track5: Track,
      track6: Track,
      track7: Track,
      track8: Track,
    })
    .describe("All 8 tracks, ordered like a DJ set with an arc."),
});
type CardInput = z.infer<typeof Card>;
type TrackInput = z.infer<typeof Track>;

// Why a delivery cannot be accepted, or null when it can.
type Check<T> = (input: T, ctx: { lastTurn: boolean }) => string | null;

// What a run hands in, and everything the model is told about handing it in.
// A run has exactly one: the whole card, or (a replace) one song.
type Delivery<T> = {
  tool: typeof CURATOR_TOOL | typeof REPLACE_TOOL;
  schema: z.ZodType<T>;
  system: string;
  // the model's answer to a delivery the check refused
  sentBack: (problem: string) => string;
  accepted: string;
  // the closing-round notes' words for it (modelCall.ts); its own when absent
  lastRound?: string;
};

// `mode` picks the rules: SYSTEM, or the jam prompt (curator.ts systemFor).
const wholeCard = (mode: "mix" | "jam"): Delivery<CardInput> => ({
  tool: CURATOR_TOOL,
  schema: Card,
  system: systemFor(mode),
  sentBack: (problem) =>
    `The card was not accepted: ${problem}. Fix it and call ${CURATOR_TOOL.name} again with the full card.`,
  accepted: "Card accepted.",
});

const oneSong = (mode: "mix" | "jam"): Delivery<TrackInput> => ({
  tool: REPLACE_TOOL,
  schema: Track,
  system: replaceSystemFor(mode),
  sentBack: (problem) => `The track was not accepted: ${problem}. Then call ${REPLACE_TOOL.name} again.`,
  accepted: "Track accepted.",
  lastRound: "single track you can pick",
});

// What one run shares between its parts.
type Run<T> = {
  seams: Seams;
  delivery: Delivery<T>;
  remember: boolean; // keep the conversation in the notebook
  check: Check<T>;
  budget: SearchBudget; // the request-wide search allowance
  onCommit?: (attempt: number, gap: string | null) => void;
  // Told each query as the model asks for it, before the search runs, so the
  // waiting screen can show what the agent is doing (routes/runs.ts sends it on as
  // a "search" event). Nothing the model is sent changes.
  // `id` numbers this run's searches 1, 2, 3 … in the order the model asked
  // for them. onSearched is told what became of search `id` (searchStep.ts),
  // and onRound each model call as it finishes — both for the browser's trace
  // of the run, both observation only.
  onSearch?: (query: string, id: number) => void;
  onSearched?: (id: number, o: SearchObservation, timing: SearchTiming) => void;
  onRound?: (round: number) => void;
  // Each model call (round n) as it leaves and as it comes back, for the
  // browser's lane of the model's own time — observation only, like the
  // three above. See wrapModelCall below for exactly what is between them.
  onModelCall?: (n: number) => void;
  onModelAnswer?: (n: number, a: ModelAnswer) => void;
  searchesAsked: number;
  rounds: number; // model calls so far in THIS run (the thread may hold older ones)
  // For the run's log line (runLog.ts).
  tokensIn: number;
  tokensOut: number;
  liveSearches: SearchBudget; // this run's own search cap; spent() = quota used
  delivered?: T; // set only when the check accepted it
  // A failure that must end the run. LangChain turns what a tool throws into
  // a message for the model, so "stop everything" is said two ways: remember
  // the error here, and pull the plug with `stop`.
  fatal?: unknown;
  stop: AbortController;
  // Aborted when the run is over: `stop`, the deadline or the caller. The
  // agent and the search queue both listen to this one.
  signal: AbortSignal;
};

// What one model call came back with, as far as it is known there:
//   searches   search_spotify calls in the answer that will run (after a
//              delivery mixed with searches is trimmed to the delivery alone)
//   committed  the answer calls the delivery tool — the check may still send
//              it back, which costs another round
//   failed     the call threw (Anthropic error, abort); an error follows
// searches/committed are absent when the answer is not a message (a Command).
type ModelAnswer = { searches?: number; committed?: boolean; failed?: true };

// What a run used, told once when it ends (RunOpts.onEnd).
type RunTotals = {
  rounds: number;
  tokensIn: number;
  tokensOut: number;
  liveSearches: number; // the curator's own, without track resolution's
  remembered: boolean; // an adjust that continued the card's thread
};

// A watcher (the route's SSE writer) must never be the reason a run changes:
// LangChain hands what a tool throws back to the model as a message.
function observe(fn: () => void) {
  try {
    fn();
  } catch (err) {
    console.warn(`[curator-lc] an observer threw: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// Tool 1: the Spotify search. Results go back to the model fenced exactly as
// the hand-written loop fences them (catalog rows are untrusted). The rules —
// cache, budgets, two at a time, quota — are in searchStep.ts.
function searchTool<T>(run: Run<T>) {
  const step = makeSearchStep({
    // A test's stand-in search has no cache: every call counts.
    isCached: run.seams.search ? () => false : isSearchCached,
    search: run.seams.search ?? searchCatalog,
    loop: run.liveSearches,
    request: run.budget,
    concurrency: SEARCH_CONCURRENCY,
    onFatal: (err) => {
      run.fatal = err;
      run.stop.abort();
    },
    signal: run.signal,
  });
  return tool(
    ({ query }) => {
      // Numbered here, synchronously, at ask time: two searches run at once
      // and finish out of order, so the order they were asked in is the one
      // that holds.
      const id = ++run.searchesAsked;
      observe(() => run.onSearch?.(query, id));
      return step(query, (o, timing) => run.onSearched?.(id, o, timing));
    },
    {
    name: SEARCH_TOOL.name,
    description: SEARCH_TOOL.description,
      schema: z.object({ query: z.string().describe("Free-text search") }),
      extras: { providerToolDefinition: SEARCH_TOOL },
    }
  );
}

// Tool 2: delivering the card is a TOOL, as in the hand-written loop — not the model's
// final answer in a fixed shape (responseFormat: providerStrategy). That was
// tried first and measured: 3 of 6 eval runs, twice, spent all 8 rounds on
// searches like "placeholder" and never delivered (evals/runs 2026-11-20,
// 2026-11-21). Nothing is forced: tool choice stays "auto", so this also works
// on models that reject forcing.
//
// The check runs inside the tool:
//   - problem → the tool throws; LangChain hands the message back to the model
//     as a failed tool result, and the loop goes on
//   - no problem → returnDirect ends the run
function deliverTool<T>(run: Run<T>) {
  const { tool: definition, schema, sentBack, accepted } = run.delivery;
  let attempt = 0;
  return tool(
    async (input: T) => {
      attempt++;
      // No round left to fix anything in: tell the check, so a soft problem
      // is accepted instead of bounced into the round limit.
      let problem = run.check(input, { lastTurn: run.rounds >= ROUND_LIMIT });
      // Test switch: reject the first card once, to watch a send-back.
      if (LESSON.LC_TEST_BOUNCE && attempt === 1 && !problem) {
        problem = "test: this is a practice rejection, the card is fine";
      }
      run.onCommit?.(attempt, problem);
      if (problem) {
        console.warn(`[curator-lc] ${definition.name} sent back (${problem})`);
        throw new Error(sentBack(problem));
      }
      run.delivered = input;
      return accepted;
    },
    {
      name: definition.name,
      description: definition.description,
      schema,
      returnDirect: true,
      extras: { providerToolDefinition: definition },
    }
  );
}

// One agent per run, because both tools hold per-run state.
function makeAgent<T>(run: Run<T>) {
  const deliver = run.delivery.tool.name;
  return createAgent({
    // Same request settings as the hand-written loop: 4000 tokens of room, three retries.
    // LC_MODEL=claude-opus-5-5 node lc/curator-lc.ts tries another model.
    // (LC_MODEL is honoured everywhere, not only in practice runs: the evals
    // use it to measure another model.)
    model:
      run.seams.model ??
      new ChatAnthropic({
        model: process.env.LC_MODEL || MODEL,
        maxTokens: 4000,
        maxRetries: 3,
      }),
    tools: [searchTool(run), deliverTool(run)],
    // Picked per run, not per thread: a remembered thread's checkpoints hold
    // the conversation, and the system prompt is added to each model call.
    systemPrompt: run.delivery.system,
    ...(run.remember ? { checkpointer: memory } : {}),
    // Order matters. LangChain runs the after-model hooks last-to-first, and
    // only the FIRST middleware's hook may send the run back to the model
    // (jumpTo) without skipping the hooks before it. Ours is first so that
    // the nudge below still passes through the round counter.
    middleware: [
      // Our own part, around every model call.
      createMiddleware({
        name: "CuratorRounds",
        wrapModelCall: async (request, handler) => {
          // The call about to be made is round number run.rounds + 1.
          const n = run.rounds + 1;
          // Watched for the browser's trace: from just before the request
          // leaves to the whole answer being back — the model's thinking AND
          // its writing (the card streams inside the delivering round), plus
          // any retries ChatAnthropic makes (maxRetries). The round limit
          // stops a run before this hook (modelCallLimitMiddleware's
          // beforeModel), so every start here is a real model call.
          observe(() => run.onModelCall?.(n));
          let response;
          try {
            // The last two rounds: only the delivery tool is left, and the
            // model is told so (modelCall.ts). Not forced.
            const what = run.delivery.lastRound;
            response = await handler(
              n >= ROUND_LIMIT
                ? lastRoundRequest(request, deliver, what)
                : n >= CLOSING_ROUND
                  ? closingRoundRequest(request, deliver, what)
                  : request
            );
          } catch (err) {
            // An Anthropic failure (dead key, no credit, overloaded) is marked
            // here so the route can tell the visitor "our side, not yours".
            run.fatal ??= modelFailure(err) ?? undefined;
            observe(() => run.onModelAnswer?.(n, { failed: true }));
            throw err;
          }
          // A delivery written next to other tool calls is handled alone —
          // otherwise the run crashes (modelCall.ts, part 3).
          if (!AIMessage.isInstance(response)) {
            observe(() => run.onModelAnswer?.(n, {}));
            return response;
          }
          const alone = deliveryAlone(response, deliver);
          const kept = (alone?.tool_calls ?? response.tool_calls ?? []) as { name: string }[];
          observe(() =>
            run.onModelAnswer?.(n, {
              searches: kept.filter((c) => c.name === SEARCH_TOOL.name).length,
              committed: kept.some((c) => c.name === deliver),
            })
          );
          if (!alone) return response;
          console.warn(
            `[curator-lc] ${deliver} came with ${alone.dropped.join(",")} — handling the delivery alone`
          );
          return new AIMessage({
            id: response.id,
            name: response.name,
            content: alone.content as any,
            tool_calls: alone.tool_calls,
            additional_kwargs: response.additional_kwargs,
            response_metadata: response.response_metadata,
            usage_metadata: response.usage_metadata,
          });
        },
        afterModel: {
          canJumpTo: ["model"],
          hook: (state) => {
            run.rounds++;
            observe(() => run.onRound?.(run.rounds));
            const used = tokensOf(state.messages.at(-1));
            run.tokensIn += used.in;
            run.tokensOut += used.out;
            const calls = ((state.messages.at(-1) as any)?.tool_calls ?? []) as { name: string }[];
            // Why it stopped, for words and for anything cut off: "max_tokens"
            // is an answer that ran out of room, not a choice.
            const stop = (state.messages.at(-1) as any)?.additional_kwargs?.stop_reason ?? "no stop reason";
            console.log(
              `[curator-lc] round ${run.rounds}: ` +
                (calls.map((c) => `tool:${c.name}`).join(",") || "text only") +
                (calls.length === 0 || stop === "max_tokens" ? ` (${stop})` : "")
            );
            // Plain words instead of a tool call would end the run with no
            // card. As the hand-written loop did: say "deliver now" and go on. Not after
            // the last round — there is no round left to answer in, and the
            // run ends with its error.
            if (calls.length === 0 && run.rounds < ROUND_LIMIT) {
              return {
                messages: [new HumanMessage(deliverNudge(deliver))],
                jumpTo: "model" as const,
              };
            }
          },
        },
      }),
      // Rounds: the hard safety net. It ends the run without a card.
      modelCallLimitMiddleware({ runLimit: ROUND_LIMIT, exitBehavior: "end" }),
    ],
  });
}

// Stand-ins for the two outside services, for ../test/lcCurator.test.ts only.
// The server and the evals never pass them.
type Seams = {
  model?: BaseChatModel;
  search?: (query: string) => Promise<unknown>;
};

type RunOpts = {
  onCommit?: (attempt: number, gap: string | null) => void;
  onSearch?: (query: string, id: number) => void;
  onSearched?: (id: number, o: SearchObservation, timing: SearchTiming) => void;
  onRound?: (round: number) => void;
  onModelCall?: (n: number) => void;
  onModelAnswer?: (n: number, a: ModelAnswer) => void;
  // Told once, however the run ends: card, no card or stopped. The evals save
  // it; observation only, like the others.
  onEnd?: (totals: RunTotals) => void;
  signal?: AbortSignal;
  budget?: SearchBudget;
  // jam mode (specs/0006). generateCard takes it from here; adjustCard
  // and replaceTrack ignore it and read the card's own mode.
  mode?: "mix" | "jam";
} & Seams;

// Throw away everything the notebook holds for a thread — the book's entry
// (if it has one) and the checkpoints. Used when a run fails: MemorySaver
// saves after every step, so a failed run has already written pages that
// nothing would ever continue or evict.
async function forget(threadId: string) {
  threads.drop(threadId);
  await memory.deleteThread(threadId).catch(() => {});
}

// One run: send a message, get back an accepted delivery.
// `threadId` is the page of the notebook it continues and is saved on; null
// keeps nothing, so such a run has no checkpoints to clean up.
// onItem(i, track) fires for each track of a card as the model finishes
// writing it.
async function runAgent<T>(
  threadId: string | null,
  content: string,
  delivery: Delivery<T>,
  check: Check<T>,
  onItem: ((index: number, track: any) => void) | undefined,
  { onCommit, onSearch, onSearched, onRound, onModelCall, onModelAnswer, onEnd, signal, budget, model, search }: RunOpts,
  // What kind of run this is, for its log line.
  about: { kind: "generate" | "adjust" | "replace"; remembered?: boolean }
): Promise<T> {
  // Three ways a run is stopped: our deadline, the caller (the visitor left),
  // or a fatal failure inside a tool. Kept apart as facts — see the catch.
  const deadline = AbortSignal.timeout(RUN_DEADLINE_MS);
  const stop = new AbortController();
  const run: Run<T> = {
    seams: { model, search },
    delivery,
    remember: threadId !== null,
    check,
    // Called without a budget — evals, the demo below — the run makes a
    // private one of its own size and behaves as if it were alone.
    budget: budget ?? makeSearchBudget(SEARCH_LIMIT),
    onCommit,
    onSearch,
    onSearched,
    onRound,
    onModelCall,
    onModelAnswer,
    searchesAsked: 0,
    rounds: 0,
    tokensIn: 0,
    tokensOut: 0,
    liveSearches: makeSearchBudget(SEARCH_LIMIT),
    stop,
    signal: AbortSignal.any([deadline, stop.signal, ...(signal ? [signal] : [])]),
  };
  const started = Date.now();
  // The run's one log line, whatever way it ends (runLog.ts), and its totals
  // for whoever is watching.
  const logRun = (outcome: "card" | "no card" | "stopped") => {
    console.log(
      runSummary({
        ...about,
        outcome,
        rounds: run.rounds,
        liveSearches: run.liveSearches.spent(),
        tokensIn: run.tokensIn,
        tokensOut: run.tokensOut,
        ms: Date.now() - started,
      })
    );
    observe(() =>
      onEnd?.({
        rounds: run.rounds,
        tokensIn: run.tokensIn,
        tokensOut: run.tokensOut,
        liveSearches: run.liveSearches.spent(),
        remembered: about.remembered ?? false,
      })
    );
  };
  const reader = makeCardStream(delivery.tool.name, (i, t) => onItem?.(i, t));
  try {
    // stream, not invoke: with streamMode "messages" every small piece the
    // model writes arrives here as [piece, info]. The pieces of the delivery
    // tool's arguments are what makes tracks appear one by one (cardStream.ts).
    const stream = await makeAgent(run).stream(
      { messages: [{ role: "user", content }] },
      {
        streamMode: "messages",
        // Which page of the notebook this run reads and writes.
        ...(threadId !== null ? { configurable: { thread_id: threadId } } : {}),
        // LangGraph's own step counter (default 25). Every node is a step —
        // the model, the tools, each middleware hook — about 5 per round here,
        // so the default would cut a run at round 5. ROUND_LIMIT is the real
        // limit; this only has to stay out of its way.
        recursionLimit: ROUND_LIMIT * 10,
        signal: run.signal,
      }
    );
    for await (const [piece] of stream) {
      reader.push((piece as any)?.tool_call_chunks);
    }
  } catch (err) {
    logRun(signal?.aborted || deadline.aborted ? "stopped" : "no card");
    // The real reason first: Spotify's quota or an Anthropic failure, not the
    // abort or the wrapper it surfaced as.
    if (run.fatal) throw run.fatal;
    // A visitor who left wins over the deadline: the route recognises its own
    // signal and stops quietly. A deadline alone becomes a named error.
    if (deadline.aborted && !signal?.aborted) {
      // `code`: which way the run ended, for the route's failure code
      // (../failureCode.ts) — so it never has to match on these words.
      throw Object.assign(new Error(`Curator run exceeded its ${RUN_DEADLINE_MS / 60000}-minute deadline`), {
        code: "deadline",
      });
    }
    throw err;
  }
  // A fatal failure does not always surface as a throw: the abort can land
  // after the stream has already ended. The real reason still wins.
  if (run.fatal) {
    logRun("no card");
    throw run.fatal;
  }

  // Only what the check accepted counts.
  const delivered = run.delivered;
  logRun(delivered ? "card" : "no card");
  if (!delivered) {
    throw Object.assign(
      new Error(
        run.rounds >= ROUND_LIMIT
          ? `The curator used all ${ROUND_LIMIT} rounds without finishing a card.`
          : "The curator stopped without delivering a card."
      ),
      { code: "no-card" }
    );
  }
  return delivered;
}

// A delivered card as the rest of the app knows it: tracks as a list, and the
// thread it lives on.
function toCard(card: CardInput, threadId: string): MixtapeCard {
  const tracks = toTrackList(card.tracks);
  const withRef = tracks.filter((t) => t.ref && t.ref !== "none").length;
  console.log(`[curator-lc] ${withRef}/${tracks.length} tracks committed with a search ref`);
  return { ...card, tracks, threadId } as MixtapeCard;
}

// Make a card. `owner` is the visitor this card's memory thread belongs to
// (routes/runs.ts passes the session identity).
// The returned card carries its `threadId`.
async function generateCard(
  prompt: string,
  {
    seed,
    onTrack,
    owner = "",
    ...opts
  }: RunOpts & {
    seed?: { name: string; tracks: { artist: string; title: string }[]; total: number } | null;
    onTrack?: (index: number, t: { artist: string; title: string }) => void;
    owner?: string;
  } = {}
): Promise<MixtapeCard> {
  const threadId = crypto.randomUUID();
  const grounded = makeGroundingGate({ hard: cardIncompleteReason, lookup: recallByRef });
  const ownTitle = makeTitleGate(prompt);
  let card: CardInput;
  try {
    card = await runAgent(
      threadId,
      generateUserContent(prompt, seed),
      wholeCard(opts.mode ?? "mix"),
      // The rules are curator.ts's, unchanged: 8 filled slots, nothing hollow,
      // note facts that match the search results, a title the prompt did not
      // dictate. Both gates are fresh per run: each counts its own send-backs.
      (input, ctx) => grounded(input, ctx) ?? ownTitle(input, ctx),
      onTrack && ((i, t) => i < TRACK_COUNT && t?.artist && t?.title && onTrack(i, t)),
      opts,
      { kind: "generate" }
    );
  } catch (err) {
    // A failed run is never continued, so its pages are thrown away now.
    await forget(threadId);
    throw err;
  }
  // Recorded only now: a thread whose run failed is never continued.
  threads.add(threadId, owner);
  return toCard(card, threadId);
}

// Adjust a card. Only the changed rows come back: the model delivers the
// whole card again and cardDiff.ts compares. With memory when there is some: if the
// card's thread is known and belongs to this visitor, the run continues it
// (the model still has every search result); otherwise — an unknown id,
// someone else's thread, or a thread that has had its MAX_ADJUSTS_PER_THREAD —
// it starts a new thread from the card alone.
async function adjustCard(
  card: MixtapeCard,
  adjustment: string,
  {
    onChange,
    owner = "",
    ...opts
  }: RunOpts & {
    onChange?: (i: number, c: { index: number; track: { artist: string; title: string } }) => void;
    owner?: string;
  } = {}
): Promise<AdjustDiff> {
  const mine = threads.owns(card.threadId, owner) ? card.threadId : null;
  const remembered = mine !== null && !threads.spent(mine);
  // A spent thread is let go before the run: whatever happens next, nothing
  // will continue it.
  if (mine !== null && !remembered) await forget(mine);
  const threadId = remembered ? mine : crypto.randomUUID();
  const ownTitle = makeTitleGate(adjustment);
  let changeCount = 0;
  let next: CardInput;
  try {
    next = await runAgent(
      threadId,
      adjustMessage(card, adjustment),
      // The mode is the card's, never the caller's: a jam card is refined
      // with the jam rules and a mixtape with SYSTEM, whatever opts say.
      wholeCard(card.mode ?? "mix"),
      // As in the hand-written loop, an adjust gets the completeness check but not the
      // note-facts check — and a card that changes nothing is sent back, as is
      // one renamed to what the request dictated.
      (input, ctx) =>
        cardIncompleteReason(input) ??
        (isEmptyDiff(diffCards(card, { ...input, tracks: toTrackList(input.tracks) }))
          ? "it changed nothing — the card is the same as before"
          : input.title === card.title
            ? null
            : ownTitle(input, ctx)),
      onChange &&
        ((i, t) => {
          if (i === 0) changeCount = 0; // a card sent back is written again from the top
          if (i >= card.tracks.length || !t?.artist || !t?.title || sameTrack(card.tracks[i], t)) return;
          onChange(changeCount++, { index: i, track: t });
        }),
      opts,
      { kind: "adjust", remembered }
    );
  } catch (err) {
    // A run that died halfway can leave the thread unusable (a tool call with
    // no answer). Forget it — a remembered thread and a brand-new one alike;
    // the next adjust starts fresh from the card.
    await forget(threadId);
    throw err;
  }
  // A continued thread has one adjust more behind it; a new one starts at 0.
  if (remembered) threads.adjusted(threadId);
  else threads.add(threadId, owner);
  const diff = diffCards(card, toCard(next, threadId));
  if (threadId !== card.threadId) diff.threadId = threadId;
  return diff;
}

// Replace the song at `position` (from 0). The model delivers one track and
// nothing else (REPLACE_TOOL); this code puts it in the row, so no answer it
// can give touches the other rows, the title, the vibe or the accent.
//
// It runs in a conversation of its own that is never saved, not in the card's
// remembered one. The message carries all it needs (the request, the card, the
// slot), so it does not pay to replay the card's history, does not use up one
// of the thread's MAX_ADJUSTS_PER_THREAD, and a failed replace cannot cost the
// card its memory. A later refine continues the card's own thread and still
// sees the new song: adjustMessage sends it the card as it is then.
async function replaceTrack(
  card: MixtapeCard,
  position: number,
  {
    onChange,
    ...opts
  }: RunOpts & {
    onChange?: (i: number, c: { index: number; track: { artist: string; title: string } }) => void;
  } = {}
): Promise<AdjustDiff> {
  const gate = makeGroundingGate({
    hard: (input) => replacementGap(card, position, input, recallByRef),
    lookup: recallByRef,
  });
  const { ref, artist, title, note } = await runAgent(
    null,
    replaceMessage(card, position),
    // the card's mode, never the caller's, as in adjustCard
    oneSong(card.mode ?? "mix"),
    (track, ctx) => {
      const tracks: unknown[] = new Array(position);
      tracks[position] = track;
      return gate({ tracks }, ctx);
    },
    undefined,
    opts,
    { kind: "replace" }
  );
  const change = { index: position, track: { ref, artist, title, note } };
  // Told once, on acceptance: there is no second row to wait for, and a song
  // the check refused is never shown.
  observe(() => onChange?.(0, change));
  return { changes: [change] };
}

export { generateCard, adjustCard, replaceTrack };
export type { ModelAnswer, RunTotals };
// For ../test/lcCurator.test.ts only: the notebook, to check what a run left
// in it, and the adjust limit.
export { memory as _memory, MAX_ADJUSTS_PER_THREAD };

// Run directly: make a card, then adjust it on the same thread.
if (import.meta.main) {
  const show = (label: string, card: MixtapeCard) => {
    console.log(`\n${label}: ${card.title} — ${card.vibe}  [${card.accent}]`);
    card.tracks.forEach((t, i) => console.log(`${i + 1}. ${t.artist} — ${t.title}\n   ${t.note}`));
  };
  const onCommit = (attempt: number, gap: string | null) =>
    console.log(`[check] attempt ${attempt}: ${gap ?? "accepted"}`);
  try {
    let started = Date.now();
    const stamp = () => `${((Date.now() - started) / 1000).toFixed(1)} s`;
    const card = await generateCard("rainy Sunday morning, slow coffee", {
      onCommit,
      onTrack: (i, t) => console.log(`  [${stamp()}] track ${i + 1}: ${t.artist} — ${t.title}`),
    });
    show("CARD", card);
    console.log(stamp());

    started = Date.now();
    const adjustment =
      process.env.LC_ADJUST || "swap the two slowest tracks for something warmer";
    const diff = await adjustCard(card, adjustment, {
      onCommit,
      onChange: (_, c) =>
        console.log(`  [${stamp()}] change at ${c.index + 1}: ${c.track.artist} — ${c.track.title}`),
    });
    console.log(`\nADJUSTED (“${adjustment}”): ${diff.changes.length} rows changed`);
    for (const c of diff.changes) {
      console.log(`${c.index + 1}. ${c.track.artist} — ${c.track.title}\n   ${c.track.note}`);
    }
    console.log(stamp());
  } finally {
    // Wait for the LangSmith trace to be sent before the script exits.
    await awaitAllCallbacks();
  }
}
