// Upstream failure, classified — so the visitor's copy and the health check
// both say what actually happened instead of "Generation failed."
//
//  1. /healthz fails on what only a person can fix (health.ts): a dead key, an
//     account that cannot pay, a model that is gone. A busy hour, like Spotify's
//     daily quota, clears itself and stays out of it.
//  2. The visitor is told whose problem it is: "our side, not yours", or "busy,
//     try in a minute". "Try the same prompt again" would help with neither.
//
// Pure: takes the error's shape, not the SDK class (routes/runs.ts decides whether
// the error came from the Anthropic client; Spotify errors carry `status`
// too and must not be mistaken for it). ADR 0003: thin route, pure module.

import { errorStatus, messageOf } from "./errors.ts";

type UpstreamKind =
  | "anthropic-auth" // 401/403: the key is wrong or revoked — persistent
  | "anthropic-billing" // no credit, or a spend limit is reached — persistent
  | "anthropic-no-model" // 404: Anthropic does not have the model — persistent
  | "anthropic-busy" // 429 / 5xx / 529: transient, retry in a bit
  | null; // not an Anthropic failure we recognise

interface Classified {
  kind: UpstreamKind;
  // What the visitor sees. Lowercase, in the app's voice.
  message: string | null;
  // Persistent failures are remembered (makeOutageTracker) and fail /healthz;
  // transient ones are not.
  persistent: boolean;
}

const OFFLINE_COPY = "the curator is offline right now — our side, not yours. try again later.";
const BUSY_COPY = "the curator is busy right now — try again in a minute.";

// Anthropic's words for an account that cannot pay. The API tier's monthly limit
// comes as a 429, but unlike a rate limit it does not clear after a minute.
const CANNOT_PAY = /credit balance|billing|purchase credits|API usage limits|enforced_spend_limit_reached/i;

function classifyUpstream(err: unknown, fromAnthropic: boolean): Classified {
  if (!fromAnthropic || !err) return { kind: null, message: null, persistent: false };
  const status = errorStatus(err) ?? 0;
  const text = messageOf(err) ?? "";
  if (status === 401 || status === 403) {
    return { kind: "anthropic-auth", message: OFFLINE_COPY, persistent: true };
  }
  if (status === 402 || ((status === 400 || status === 429) && CANNOT_PAY.test(text))) {
    return { kind: "anthropic-billing", message: OFFLINE_COPY, persistent: true };
  }
  if (status === 404) {
    return { kind: "anthropic-no-model", message: OFFLINE_COPY, persistent: true };
  }
  if (status === 429 || status >= 500) {
    return { kind: "anthropic-busy", message: BUSY_COPY, persistent: false };
  }
  return { kind: null, message: null, persistent: false };
}

// Remembers the last persistent failure until a run succeeds. In memory, like
// the caps: a restart forgets it, and the next failed run remembers it again
// within one request, so the monitor is at most one visitor behind.
function makeOutageTracker() {
  let current: { kind: UpstreamKind; since: number; message: string } | null = null;
  return {
    // Call from every upstream catch. Returns the classification so the route
    // can pick the visitor's copy from the same verdict.
    note(err: unknown, fromAnthropic: boolean, now = Date.now()): Classified {
      const c = classifyUpstream(err, fromAnthropic);
      if (c.persistent && c.kind) current = { kind: c.kind, since: now, message: messageOf(err) ?? "" };
      return c;
    },
    // Call after a run that reached the model and came back — the key works.
    clear() {
      current = null;
    },
    // For /healthz: null when the curator is believed reachable.
    current() {
      return current;
    },
  };
}

export type { UpstreamKind, Classified };
export { classifyUpstream, makeOutageTracker, OFFLINE_COPY, BUSY_COPY };
