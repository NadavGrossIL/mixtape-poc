// The facts the browser needs to show an honest trace of one curator run:
// each search (what was asked, in which order, what came back), how many
// model rounds it took, how long each phase took — and, for every song on
// the finished card, which of THIS run's searches returned it.
//
// Why it exists: the waiting screen listed the searches and the card listed
// the songs, with nothing joining them, so the trail read as decoration
// (design panel 2026-11-29, A3). The join is already true on the server:
// every search row carries a `ref` (the Spotify track id) and the curator
// copies that ref onto each track it commits. This module keeps the rows'
// refs per search and answers "which searches returned this song".
//
// Only for the browser, never the model: nothing here is sent to it.
// Bounded: queries are cut to 80 characters and at most MAX_TRACED_SEARCHES
// searches are listed in the summary (the live events still number them all).
// The refs themselves never leave the server through this module.
//
// Pure: the clock is passed in, so the test needs no timers.

import type { SearchObservation, SearchTiming } from "./lc/searchStep.ts";
import type { ModelAnswer } from "./lc/curator-lc.ts";

const MAX_QUERY_CHARS = 80;
const MAX_TRACED_SEARCHES = 64;

type Outcome = SearchObservation["outcome"];

// The `search` event: sent when the search tool is run, before the search
// itself. `at` is when LangChain ran the tool — after the model's WHOLE
// answer has arrived (the tools run once the model call is over), so it sits
// just after that round's `rounded.at`, not when the model wrote the query.
type SearchAsked = { id: number; query: string; at: number };

// The `searched` event: sent when that search is answered or refused.
//   at      when the answer (or refusal) was known
//   count   rows that came back (only when outcome is "results")
//   cached  answered from the server's search cache (no Spotify quota spent)
//   ms      from `search.at` to `searched.at`: the wait for a free slot plus
//           the call
//   waitMs  the wait for a free slot alone (two searches at a time)
//   callMs  the search call alone: the Spotify request, or the cache read
//           when cached (~0). Absent when nothing was called (repeat-cap,
//           budget). Includes whatever spotify.ts does inside the request
//           (a token refresh, a 429 back-off).
type SearchAnswered = {
  id: number;
  outcome: Outcome;
  cached: boolean;
  count?: number;
  ms: number;
  at: number;
  waitMs?: number;
  callMs?: number;
};

type SearchFact = {
  id: number;
  query: string;
  at: number;
  outcome?: Outcome;
  cached?: boolean;
  count?: number;
  ms?: number;
  waitMs?: number;
  callMs?: number;
};

// The `round` event: model call n left. `at` = just before the request.
type RoundStarted = { n: number; at: number };
// The `rounded` event: model call n came back (or threw). `at` = when the
// whole answer was in; `ms` = from `round.at`, so the model's thinking AND
// writing (the card streams inside the round that delivers it) plus any SDK
// retries. searches / committed / failed: lc/curator-lc.ts ModelAnswer.
type RoundEnded = { n: number; at: number; ms: number } & ModelAnswer;
// One model call in `done.trace.calls`: `at` is when it LEFT (as a search's
// `at` is when it was asked), `ms` its duration. No `ms` = never came back.
type CallFact = { n: number; at: number; ms?: number } & ModelAnswer;

// Where one song on the card came from.
//   search   the song on the card IS the record the curator quoted, and
//            `from` lists this run's searches whose results held it
//   earlier  the song IS the quoted record, but no search in this run
//            returned it: a refine that continued the card's conversation
//            (the model still holds earlier runs' results), or a ref carried
//            over from the card itself
//   no-ref   the curator wrote no ref ("none"): it says it did not take the
//            song from a search result
//   unmatched the quoted ref did not lead to the song on the card (a
//            mis-copied ref, or the record could not be confirmed); whether
//            the song was still found on Spotify another way is `resolved`
// `from` is empty unless source is "search".
// `hits` (beside `from`, same ids): where the record sat in each of those
// searches — `rank` 1-based among the `of` rows the model was sent, which
// are Spotify's results in Spotify's order (a cached search: the order when
// it was cached). Only with source "search".
type TrackSource = {
  index: number;
  source: "search" | "earlier" | "no-ref" | "unmatched";
  from: number[];
  hits?: { id: number; rank: number; of: number }[];
};

type Phase = "seed" | "curate" | "check";

// What a finished run's `done` event carries beside the card.
type RunTraceReport = {
  searches: SearchFact[];
  searchCount: number; // every search the model asked for, even past the listed cap
  rounds: number; // model calls this run made
  tracks: TrackSource[];
  // server clock, ms: when each phase started (from the stream's start) and
  // how long it took; totalMs is the whole request until `done`
  phases: { phase: Phase; at: number; ms: number }[];
  totalMs: number;
  // every model call, in order (rounds is still the plain count)
  calls: CallFact[];
  // summed time, ms, server-measured. Calls overlap (searches two at a
  // time, checks three at a time), so a sum can exceed the wall clock; the
  // wall clock of the check is phases' "check".
  //   searchCallMs      every search's callMs, cache reads included
  //   searchLiveCallMs  only searches not answered from the cache: the
  //                     Spotify search requests themselves
  //   checkMs           each song's check, `resolving` → `resolved`: the
  //                     whole of spotify.ts resolveTrack (lookups by ref,
  //                     fallback searches, its cache reads)
  searchCallMs: number;
  searchLiveCallMs: number;
  checkMs: number;
};

type TrackLike = { index: number; ref?: unknown; resolved?: unknown; spotifyUri?: unknown };

// The refs in a search's rows. The curator's search returns an array of
// catalog rows with a `ref` each (spotify.ts catalogRow); anything else —
// a test's stand-in — counts as no rows known.
function refsOf(found: unknown): string[] | null {
  const rows = rowRefs(found);
  return rows && rows.filter((r): r is string => r !== null);
}

// The ref of every row, in order, null where a row has none — so a row's
// place is its rank among the rows the model was sent.
function rowRefs(found: unknown): (string | null)[] | null {
  if (!Array.isArray(found)) return null;
  return found
    .map((row) => (row && typeof row === "object" ? (row as { ref?: unknown }).ref : undefined))
    .map((r) => (typeof r === "string" && r !== "" ? r : null));
}

// "spotify:track:6rqh…" → "6rqh…", the same split spotify.ts refOf makes.
function idOfUri(uri: unknown): string {
  return typeof uri === "string" ? uri.split(":").pop() || "" : "";
}

const sum = (xs: (number | undefined)[]) => xs.reduce<number>((a, x) => a + (x ?? 0), 0);

function makeRunTrace(now: () => number = Date.now) {
  const started = now();
  const at = () => now() - started;
  const searches = new Map<number, SearchFact>();
  const refsBySearch = new Map<number, (string | null)[]>();
  const calls = new Map<number, CallFact>();
  const checking = new Map<number, number>();
  let checkMs = 0;
  let rounds = 0;
  const phases: { phase: Phase; at: number }[] = [];

  // Where each song came from. Read AFTER resolution: "the song on the card
  // is the quoted record" is only known once the resolved record's id can
  // be compared with the ref (spotify.ts verifyRef rejects a ref whose
  // record does not match the written artist and title).
  function sources(tracks: TrackLike[]): TrackSource[] {
    return tracks.map((t) => {
      const ref = typeof t.ref === "string" ? t.ref : "";
      if (!ref || ref === "none") return { index: t.index, source: "no-ref", from: [] };
      if (!t.resolved || idOfUri(t.spotifyUri) !== ref) return { index: t.index, source: "unmatched", from: [] };
      const hits = [...refsBySearch.entries()]
        .filter(([, refs]) => refs.includes(ref))
        .map(([id, refs]) => ({ id, rank: refs.indexOf(ref) + 1, of: refs.length }))
        .sort((a, b) => a.id - b.id);
      if (!hits.length) return { index: t.index, source: "earlier", from: [] };
      return { index: t.index, source: "search", from: hits.map((h) => h.id), hits };
    });
  }

  return {
    // ms since the trace (the stream) started
    at,
    enter(phase: Phase) {
      phases.push({ phase, at: at() });
    },
    round(n: number) {
      if (n > rounds) rounds = n;
    },
    rounds: () => rounds,
    modelCall(n: number): RoundStarted {
      const fact: CallFact = { n, at: at() };
      calls.set(n, fact);
      return { n, at: fact.at };
    },
    modelAnswer(n: number, a: ModelAnswer): RoundEnded {
      const t = at();
      const fact = calls.get(n);
      const ms = fact ? t - fact.at : 0;
      if (fact) Object.assign(fact, { ms }, a);
      return { n, at: t, ms, ...a };
    },
    // one song's check, by its place in the list being checked
    checking(i: number) {
      checking.set(i, at());
    },
    checked(i: number) {
      const from = checking.get(i);
      if (from === undefined) return;
      checking.delete(i);
      checkMs += at() - from;
    },
    asked(id: number, query: unknown): SearchAsked {
      const fact: SearchFact = { id, query: String(query).slice(0, MAX_QUERY_CHARS), at: at() };
      searches.set(id, fact);
      return { id: fact.id, query: fact.query, at: fact.at };
    },
    answered(id: number, o: SearchObservation, timing?: SearchTiming): SearchAnswered {
      const t = at();
      const fact = searches.get(id);
      const ms = fact ? t - fact.at : 0;
      const out: SearchAnswered = { id, outcome: o.outcome, cached: o.cached, ms, at: t };
      if (timing) {
        out.waitMs = timing.waitMs;
        if (timing.callMs !== undefined) out.callMs = timing.callMs;
      }
      if (o.outcome === "results") {
        const refs = rowRefs(o.found);
        if (refs) {
          // every row the model was sent, ref or not
          out.count = refs.length;
          refsBySearch.set(id, refs);
        }
      }
      if (fact) {
        const { id: _id, at: _at, ...rest } = out;
        Object.assign(fact, rest);
      }
      return out;
    },
    sources,
    report(tracks: TrackLike[]): RunTraceReport {
      const end = at();
      const all = [...searches.values()].sort((a, b) => a.id - b.id);
      return {
        searches: all.slice(0, MAX_TRACED_SEARCHES),
        searchCount: all.length,
        rounds,
        tracks: sources(tracks),
        phases: phases.map((p, i) => ({ ...p, ms: (phases[i + 1]?.at ?? end) - p.at })),
        totalMs: end,
        calls: [...calls.values()].sort((a, b) => a.n - b.n),
        searchCallMs: sum(all.map((s) => s.callMs)),
        searchLiveCallMs: sum(all.filter((s) => !s.cached).map((s) => s.callMs)),
        checkMs,
      };
    },
  };
}

export type { SearchAsked, SearchAnswered, SearchFact, TrackSource, RunTraceReport, Phase, RoundStarted, RoundEnded, CallFact };
export { makeRunTrace, refsOf, MAX_QUERY_CHARS, MAX_TRACED_SEARCHES };
