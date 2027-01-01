// One Spotify search inside a LangChain run, with the app's own rules:
//   - a cached search costs no Spotify quota, but a run may make at most
//     MAX_CACHED_SEARCHES of them: each result is fed back into the model's
//     context and replayed every later round, so a prompt that talks the
//     model into repeating cached queries would otherwise grow one run's
//     Anthropic bill without bound;
//   - a live search must fit the run's own cap (20) AND the request-wide
//     allowance shared with track resolution (searchBudget.ts);
//   - at most two searches leave at once (the model asks for nine in one go);
//   - a spent daily quota, or a login Spotify refuses, ends the run instead of
//     inviting made-up tracks;
//   - a run that has ended (`signal`) starts no search that was still waiting.
// LangChain's ready-made toolCallLimitMiddleware can't do this: it counts every
// call, cached or not, and knows nothing about the allowance resolution spends
// from later.
//
// Everything it needs is passed in, so the test needs no Spotify and no model.
//
// Each call may also be OBSERVED (the second argument): told which of the
// paths above it took, so the browser can show what really happened to a
// search — answered (from cache or live), refused, failed. Observation only:
// the text the model gets back is the same with or without an observer, and
// an observer that throws is ignored (a throw inside a tool would become a
// message to the model).
//
// The observer's second argument is how long the search took, split in two
// (measured with `now`, ms):
//   waitMs  from this step being called to a slot being free (searches leave
//           two at a time; the model often asks for more in one go)
//   callMs  the `search` call alone — a Spotify request, or a cache read when
//           `cached` (searchCatalog answers a cached query itself). Absent
//           when no call was made (repeat-cap, budget).

import { claimSearch, catalogResultContent } from "../curator.ts";
import type { SearchBudget } from "../searchBudget.ts";
import { errorMessage, errorStatus, isQuotaError } from "../errors.ts";

// Let at most `max` jobs run at once; the rest wait their turn, in order.
function makeLimiter(max: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async function limit<T>(job: () => Promise<T>): Promise<T> {
    if (running >= max) await new Promise<void>((go) => waiting.push(go));
    running++;
    try {
      return await job();
    } finally {
      running--;
      waiting.shift()?.();
    }
  };
}

// Well above an honest run's repeats (the model re-asks a handful of queries
// at most) and far below the ~context-window cost an abusive loop reaches.
const MAX_CACHED_SEARCHES = 40;

// What happened to one search, as its observer is told.
//   results     answered; `found` is what the search returned (the rows the
//               model was sent, before fencing)
//   repeat-cap  refused: this run's cache hits are used up
//   budget      refused: a live search did not fit the budgets
//   failed      Spotify errored; the model was told search is unavailable, or
//               the run is ending (Spotify refused our login, or needsResult)
//   quota       Spotify's daily quota is gone; the run is ending
type SearchObservation =
  | { outcome: "results"; cached: boolean; found: unknown }
  | { outcome: "repeat-cap" | "budget" | "failed" | "quota"; cached: boolean };
type SearchTiming = { waitMs: number; callMs?: number };
type SearchObserver = (o: SearchObservation, timing: SearchTiming) => void;

function makeSearchStep({
  isCached,
  search,
  loop,
  request,
  concurrency,
  onFatal,
  needsResult = false,
  round = () => 0,
  signal,
  maxCached = MAX_CACHED_SEARCHES,
  now = Date.now,
}: {
  isCached: (query: string) => boolean;
  search: (query: string) => Promise<unknown>;
  loop: SearchBudget; // this run's own cap
  request: SearchBudget; // the request-wide allowance
  concurrency: number;
  // Called with the error when no search can work any more (the daily quota is
  // gone, the login refused): the run must stop. (LangChain turns anything a
  // tool throws into a message for the model, so throwing alone would not.)
  onFatal: (err: unknown) => void;
  // This run can use only a song that a search returned. Two rounds of failed
  // searches before any was answered end it: more paid rounds can't help.
  needsResult?: boolean;
  round?: () => number; // the model's answers so far; one often asks for two searches
  // Aborted when the run is over, for whatever reason. Required, not optional:
  // LangChain abandons its tool calls on an abort but cannot recall one that is
  // waiting here, so without this the queue would go on spending Spotify quota
  // for nobody.
  signal: AbortSignal;
  maxCached?: number; // this run's cap on cache hits
  now?: () => number; // for the observer's timing only
}): (query: string, observe?: SearchObserver) => Promise<string> {
  const limit = makeLimiter(concurrency);
  let cachedHits = 0;
  let answered = false;
  const failedRounds = new Set<number>();
  return (query, observe) => {
    const called = now();
    return limit(async () => {
      // Inside the limiter, so the place is freed and the next one waiting
      // comes here too: the whole queue settles. It rejects rather than
      // answers, because there is no model left to tell.
      signal.throwIfAborted();
      const slot = now();
      let callMs: number | undefined;
      const tell = (o: SearchObservation) => {
        try {
          observe?.(o, { waitMs: slot - called, ...(callMs !== undefined ? { callMs } : {}) });
        } catch {
          // observation must never change the run
        }
      };
      const cached = isCached(query);
      if (cached && ++cachedHits > maxCached) {
        tell({ outcome: "repeat-cap", cached });
        return (
          `You have already searched this mixtape's queries ${maxCached} times. ` +
          `Commit now using only tracks that already came back in earlier ` +
          `search results — do not add a track you have not seen verified.`
        );
      }
      if (!claimSearch(cached, loop, request)) {
        // Note what this does NOT say: it never
        // invites the model to fall back on its own knowledge.
        tell({ outcome: "budget", cached });
        return (
          `Search budget for this mixtape is used up (${request.spent()} searches). ` +
          `Commit now using only tracks that already came back in earlier ` +
          `search results — do not add a track you have not seen verified.`
        );
      }
      let found: unknown;
      let content: string;
      const asked = now();
      try {
        found = await search(query);
        callMs = now() - asked;
        content = catalogResultContent(found);
      } catch (err) {
        callMs ??= now() - asked;
        const quota = isQuotaError(err);
        tell({ outcome: quota ? "quota" : "failed", cached });
        if (quota || errorStatus(err) === 401 || (needsResult && !answered && failedRounds.add(round()).size === 2)) {
          onFatal(err);
          throw err;
        }
        console.warn(`[curator-lc] search_spotify failed: ${errorMessage(err)}`);
        return "Spotify search is unavailable right now — rely on your own knowledge and prefer well-known recordings.";
      }
      answered = true;
      tell({ outcome: "results", cached, found });
      return content;
    });
  };
}

export type { SearchObservation, SearchObserver, SearchTiming };
export { makeLimiter, makeSearchStep };
