// The small decisions made around every model call of the LangChain curator.
// Pure, so they are tested without a model.

import { errorMessage, errorStatus, messageOf } from "../errors.ts";

// ── 1. the closing rounds ──────────────────────────────────────────
//
// The run has a round limit. The hand-written loop this replaced FORCED the delivery tool
// on its last round (tool_choice), so a run cannot end without a card. Newer
// Claude models reject forced tool choice, so here the last TWO rounds do
// the next best thing: every other tool is taken away, and the model is told
// why. It can still answer in plain words, and on the last round that ends the
// run with an error. One closing round was not enough: a run that searched for
// seven rounds answered the eighth in words and the visitor got no mixtape
// (evals run 2026-12-25). With two, words or a rejected card on the first
// still leave a round to deliver in.

// `what` is the thing to deliver: a full card, or one song (a replace).
function lastRoundNote(toolName: string, what = "full card you can build"): string {
  return (
    `\n\nThis is the last round of this run. ${toolName} is the only tool left: ` +
    `call it now with the best ${what} from the search results ` +
    `you already have. Do not answer in plain text.`
  );
}

// The round before it. Its own words, because it is not the last one.
function closingRoundNote(toolName: string, what = "full card you can build"): string {
  return (
    `\n\nSearching is over. ${toolName} is the only tool left: ` +
    `call it now with the best ${what} from the search results ` +
    `you already have. Do not answer in plain text.`
  );
}

// `request` is LangChain's ModelRequest; only the two fields used are typed.
type RoundRequest = { tools: readonly any[]; systemMessage: any };

function deliveryOnly<T extends RoundRequest>(request: T, toolName: string, note: string): T {
  return {
    ...request,
    tools: request.tools.filter((t) => t?.name === toolName),
    systemMessage: request.systemMessage.concat(note),
  };
}

function lastRoundRequest<T extends RoundRequest>(request: T, toolName: string, what?: string): T {
  return deliveryOnly(request, toolName, lastRoundNote(toolName, what));
}

function closingRoundRequest<T extends RoundRequest>(request: T, toolName: string, what?: string): T {
  return deliveryOnly(request, toolName, closingRoundNote(toolName, what));
}

// ── 2. the rounds before them ──────────────────────────────────
//
// Each round sends the whole conversation again. Anthropic is asked to keep what
// it has read for five minutes. That costs a quarter more, once. The next round,
// or a refine made in that time, pays a tenth for the same part. Not on the
// closing rounds: tools and system prompt come first in what is compared, and
// those rounds change both, so they would pay for a copy that nothing reads.
function cachedRequest<T extends { modelSettings?: Record<string, unknown> }>(request: T): T {
  return { ...request, modelSettings: { ...request.modelSettings, cache_control: { type: "ephemeral" } } };
}

// ── 3. a call that failed ──────────────────────────────────────
//
// outage.ts has to be told that an error is Anthropic's, and `instanceof
// APIError` cannot tell: @langchain/anthropic ships its own copy of the SDK. So
// the error is marked where it happens, inside the model call, where one with an
// HTTP status can only be Anthropic's. (LangChain glues a "Troubleshooting URL"
// paragraph onto some messages; it is cut off.)
//
// An answer that breaks off while it streams comes without a status, and neither
// LangChain nor the SDK asks for it again. It is given the status it would have
// had, one that outage.ts calls busy, and it is asked for once more.

// An answer that ended without saying why: the connection was closed early.
class CutShort extends Error {}

// The types of an `error` event in the stream.
const STREAM_ERRORS: Record<string, number> = { overloaded_error: 529, rate_limit_error: 429, api_error: 500 };
// fetch's error for a socket that dropped, and LangChain's for one that closed
// before the first event.
const LOST = ["TypeError: terminated", "Error: Received empty response from chat model call."];

// The status of an answer that broke off. Undefined for every other error: one
// that has a status, a run that was stopped, a bug of ours.
function brokenStatus(err: unknown): number | undefined {
  if (!(err instanceof Error) || errorStatus(err) !== undefined) return undefined;
  if (["APIError", "APIConnectionError", "APIConnectionTimeoutError"].includes(err.name)) {
    return ("type" in err && STREAM_ERRORS[String(err.type)]) || 502;
  }
  return err instanceof CutShort || LOST.includes(String(err)) ? 502 : undefined;
}

async function askAgainIfBroken<T>(ask: () => Promise<T>, signal: AbortSignal): Promise<T> {
  try {
    return await ask();
  } catch (err) {
    if (signal.aborted || brokenStatus(err) === undefined) throw err;
    console.warn(`[curator-lc] the answer broke off, asking once more: ${errorMessage(err)}`);
    return ask();
  }
}

// The error, marked, or null when it is not Anthropic's.
function modelFailure(err: unknown): (Error & { status: number; fromAnthropic: true }) | null {
  const status = errorStatus(err) ?? brokenStatus(err);
  if (status === undefined) return null;
  const message = (messageOf(err) ?? "").split("\n\nTroubleshooting URL:")[0]!;
  return Object.assign(new Error(message, { cause: err }), {
    status,
    fromAnthropic: true as const,
  });
}

// ── 4. calls that are not run ──────────────────────────────────
//
// The model sometimes writes create_mixtape AND a search in one message.
// LangChain runs each tool call as its own task and decides where to go next
// once PER TASK: the accepted delivery says "finish", the search says "back
// to the model". Both happen in the same step, both write the round counter,
// and the run dies with InvalidUpdateError. So a delivery is handled alone: the
// first one is kept, and every other call in that message is dropped.
//
// A call whose arguments LangChain could not read is dropped too: nothing will
// run it, and Anthropic rejects a conversation with a call that has no result.
//
// Returns what is left of the calls, and of `content`, where Anthropic repeats
// each one as a block. Null when there is nothing to drop.
type ToolCallLike = { name: string; id?: string };

const isCallBlock = (b: unknown): b is { type: string; id?: unknown } =>
  typeof b === "object" &&
  b !== null &&
  "type" in b &&
  typeof b.type === "string" &&
  ["tool_use", "tool_call", "tool_call_chunk"].includes(b.type);

function trimCalls<C extends ToolCallLike>(
  message: { tool_calls?: C[]; invalid_tool_calls?: { name?: string }[]; content: unknown },
  toolName: string
): { tool_calls: C[]; content: unknown; dropped: string[] } | null {
  const calls = message.tool_calls ?? [];
  const delivery = calls.find((c) => c.name === toolName);
  const kept = delivery ? [delivery] : calls;
  const dropped = [...calls.filter((c) => !kept.includes(c)), ...(message.invalid_tool_calls ?? [])];
  if (dropped.length === 0) return null;
  return {
    tool_calls: kept,
    content: Array.isArray(message.content)
      ? message.content.filter((b) => !isCallBlock(b) || kept.some((c) => c.id === b.id))
      : message.content,
    dropped: dropped.map((c) => c.name ?? "a call with no name"),
  };
}

// ── 5. an answer in plain words ────────────────────────────────
//
// A turn with no tool call would end the run without a card. The hand-written loop
// answers it with one line and carries on; these are its words, plus the
// "by calling" a model that has just narrated instead of acting needs.
function deliverNudge(toolName: string): string {
  return `Record the final result now by calling ${toolName}.`;
}

export {
  CutShort,
  askAgainIfBroken,
  cachedRequest,
  closingRoundNote,
  closingRoundRequest,
  deliverNudge,
  lastRoundNote,
  lastRoundRequest,
  modelFailure,
  trimCalls,
};
