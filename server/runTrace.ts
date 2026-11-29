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

import type { SearchObservation } from "./lc/searchStep.ts";

const MAX_QUERY_CHARS = 80;
const MAX_TRACED_SEARCHES = 64;

type Outcome = SearchObservation["outcome"];

// The `search` event: sent when the model asks, before the search runs.
type SearchAsked = { id: number; query: string; at: number };

// The `searched` event: sent when that search is answered or refused.
//   count   rows that came back (only when outcome is "results")
//   cached  answered from the server's search cache (no Spotify quota spent)
//   ms      from ask to answer, including the wait for a free slot
type SearchAnswered = { id: number; outcome: Outcome; cached: boolean; count?: number; ms: number; at: number };

type SearchFact = { id: number; query: string; at: number; outcome?: Outcome; cached?: boolean; count?: number; ms?: number };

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
type TrackSource = { index: number; source: "search" | "earlier" | "no-ref" | "unmatched"; from: number[] };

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
};

type TrackLike = { index: number; ref?: unknown; resolved?: unknown; spotifyUri?: unknown };

// The refs in a search's rows. The curator's search returns an array of
// catalog rows with a `ref` each (spotify.ts catalogRow); anything else —
// a test's stand-in — counts as no rows known.
function refsOf(found: unknown): string[] | null {
  if (!Array.isArray(found)) return null;
  return found
    .map((row) => (row && typeof row === "object" ? (row as { ref?: unknown }).ref : undefined))
    .filter((r): r is string => typeof r === "string" && r !== "");
}

// "spotify:track:6rqh…" → "6rqh…", the same split spotify.ts refOf makes.
function idOfUri(uri: unknown): string {
  return typeof uri === "string" ? uri.split(":").pop() || "" : "";
}

function makeRunTrace(now: () => number = Date.now) {
  const started = now();
  const at = () => now() - started;
  const searches = new Map<number, SearchFact>();
  const refsBySearch = new Map<number, Set<string>>();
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
      const from = [...refsBySearch.entries()]
        .filter(([, refs]) => refs.has(ref))
        .map(([id]) => id)
        .sort((a, b) => a - b);
      return { index: t.index, source: from.length ? "search" : "earlier", from };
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
    asked(id: number, query: unknown): SearchAsked {
      const fact: SearchFact = { id, query: String(query).slice(0, MAX_QUERY_CHARS), at: at() };
      searches.set(id, fact);
      return { id: fact.id, query: fact.query, at: fact.at };
    },
    answered(id: number, o: SearchObservation): SearchAnswered {
      const t = at();
      const fact = searches.get(id);
      const ms = fact ? t - fact.at : 0;
      const out: SearchAnswered = { id, outcome: o.outcome, cached: o.cached, ms, at: t };
      if (o.outcome === "results") {
        const refs = refsOf(o.found);
        if (refs) {
          // every row the model was sent, ref or not
          out.count = (o.found as unknown[]).length;
          refsBySearch.set(id, new Set(refs));
        }
      }
      if (fact) Object.assign(fact, { outcome: out.outcome, cached: out.cached, ms, ...(out.count !== undefined ? { count: out.count } : {}) });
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
      };
    },
  };
}

export type { SearchAsked, SearchAnswered, SearchFact, TrackSource, RunTraceReport, Phase };
export { makeRunTrace, refsOf, MAX_QUERY_CHARS, MAX_TRACED_SEARCHES };
