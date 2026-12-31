// The card/track shapes the server streams back. Unresolved tracks keep only
// the curator's fields; the Spotify fields land on successful resolution.
// The server's definition is server/wire.ts (zod). It cannot be imported
// here, not even as types: the production build type-checks the client before
// server/node_modules exists. server/test/wire.test.ts fails the gate when
// these stop being identical to it.

// The accent names the curator picks from (ACCENTS in server/wire.ts).
export type Accent = "ember" | "rose" | "plum" | "cobalt" | "forest" | "rust";

export interface Track {
  // the curator's handle on the search result it picked this track from.
  // Never read here; a refine sends it back with the card, so the server
  // can look the record up directly (server/lc/cardDiff.ts)
  ref?: string;
  artist: string;
  title: string;
  note: string;
  resolved: boolean;
  spotifyUri?: string | null;
  spotifyUrl?: string | null;
  albumArt?: string | null;
  // the catalog row resolution matched, as "artist — title". Never read here
  matchedName?: string;
  // from the catalog row that verified the track (spotify.ts resolveTrack)
  durationMs?: number | null;
  year?: number | null;
}

// The sleeve's stamp line. Runtime and era come from the resolved Spotify
// rows — the same records that verified the tracks — never from the model.
// Unverified tracks carry neither and won't be pressed, so the runtime is the
// runtime of what actually lands in the playlist. A segment is dropped when
// no track can supply it, so the line never says "0 MIN".
export function cardFacts(tracks: Track[]): string[] {
  const ms = tracks.reduce((sum, t) => sum + (t.durationMs ?? 0), 0);
  const years = tracks
    .map((t) => t.year)
    .filter((y): y is number => typeof y === "number");
  const facts: string[] = [];
  if (ms > 0) facts.push(`${Math.max(1, Math.round(ms / 60000))} MIN`);
  if (years.length) {
    const lo = Math.min(...years);
    const hi = Math.max(...years);
    facts.push(lo === hi ? String(lo) : `${lo}–${hi}`);
  }
  return facts;
}

export interface MixCard {
  title: string;
  vibe: string;
  accent: string;
  prompt?: string;
  seed?: { id?: string; name: string };
  tracks: Track[];
  // the curator's memory thread for this card's conversation
  // (server/lc/curator-lc.ts). Never read here, but a refine must send it
  // back with the card, so a refine can continue that conversation.
  threadId?: string;
  // "jam": a jam set — the rows show the play-this-song links (jamLinks.ts).
  // Set by the server on a jam run only; a refine sends it back untouched,
  // and the server picks the curator's rules from it.
  mode?: "mix" | "jam";
}

export interface Playlist {
  id: string;
  name: string;
  total?: number | null;
  owner?: string | null;
  // false = followed, not made by the caller — dev-mode apps may not be able
  // to read its tracks (Spotify-made ones never work), so the picker sorts
  // and labels by this
  mine?: boolean;
}

// Progress-log line for the generate stream — written sparsely by index, so
// the array can have holes until every "track" event has landed.
export interface LogTrack {
  artist: string;
  title: string;
  resolved?: boolean;
}

// Progress-log line for the refine stream.
export interface AdjustLogLine {
  index: number;
  artist: string;
  title: string;
  resolved?: boolean;
}

// ── the run trace (server/runTrace.ts) ──
// Every field below is new since 2026-11-29 and optional, so a client that
// ignores it keeps working. Times are the server's clock: `at` is ms since
// the stream started, `ms` a duration.

// What became of one search (server/lc/searchStep.ts):
//   results    answered — `count` rows came back
//   repeat-cap refused: the run's repeat searches were used up
//   budget     refused: the run's search allowance was used up
//   failed     Spotify errored; the curator was told search is unavailable
//   quota      Spotify's daily quota ran out; the run is ending
export type SearchOutcome = "results" | "repeat-cap" | "budget" | "failed" | "quota";

// `search`: the curator asked. `id` numbers this run's searches 1, 2, 3 …
// in the order asked (they can finish out of order).
export interface SearchAsked {
  query: string;
  id?: number;
  at?: number;
}

// `searched`: that search was answered or refused. `cached`: served from the
// server's search cache, no Spotify quota spent. `count` only on "results".
// `ms` = search.at → searched.at (wait for a slot + the call). `waitMs` the
// wait for a slot alone; `callMs` the call alone (Spotify, or a ~0 cache
// read), absent when nothing was called (repeat-cap, budget).
export interface SearchAnswered {
  id: number;
  outcome: SearchOutcome;
  cached: boolean;
  count?: number;
  ms: number;
  at: number;
  waitMs?: number;
  callMs?: number;
}

// What a model call came back with: `searches` it will run, `committed` it
// called create_mixtape (the check may still send the card back), `failed`
// it threw (an error event follows). Absent fields are not known.
export interface ModelAnswer {
  searches?: number;
  committed?: boolean;
  failed?: true;
}

// `round`: model call n left (`at`). `rounded`: it came back (`at` = answer
// in, `ms` = since it left: thinking, writing — the card streams inside the
// delivering round — and any SDK retries).
export interface RoundStarted {
  n: number;
  at: number;
}
export interface RoundEnded extends ModelAnswer {
  n: number;
  at: number;
  ms: number;
}

// Where one song came from:
//   search    the song is the record the curator quoted; `from` lists the ids
//             of this run's searches that returned it
//   earlier   the song is the quoted record, but no search in THIS run
//             returned it (a refine continuing the card's conversation)
//   no-ref    the curator said it took the song from no search result
//   unmatched the quoted record did not turn out to be the song on the card
// `from` is empty unless source is "search".
// `hits` (source "search" only): for each id in `from`, the record's place
// in that search, 1-based `rank` of the `of` rows the model was sent
// (Spotify's order).
export interface TrackSource {
  index: number;
  source: "search" | "earlier" | "no-ref" | "unmatched";
  from: number[];
  hits?: { id: number; rank: number; of: number }[];
}

export type RunPhase = "seed" | "curate" | "check";

// On `done`, beside the card. On a refine, `tracks` holds the changed rows
// only, by their place on the card; `searches` and ids are that run's own.
export interface RunTrace {
  searches: (SearchAsked & {
    id: number;
    at: number;
    outcome?: SearchOutcome;
    cached?: boolean;
    count?: number;
    ms?: number;
    waitMs?: number;
    callMs?: number;
  })[];
  // every search asked; `searches` lists the first 64
  searchCount: number;
  // model calls this run made
  rounds: number;
  tracks: TrackSource[];
  phases: { phase: RunPhase; at: number; ms: number }[];
  totalMs: number;
  // every model call; `at` = when it left, no `ms` = it never came back
  calls?: ({ n: number; at: number; ms?: number } & ModelAnswer)[];
  // summed ms (calls overlap, so a sum can exceed wall time): every search
  // call, only the non-cached ones (Spotify requests), each song's check
  searchCallMs?: number;
  searchLiveCallMs?: number;
  checkMs?: number;
}

// The one cause of a failed generate or refine (server/failureCode.ts).
export type RunFailureCode =
  | "quota"
  | "curator-offline"
  | "curator-busy"
  | "deadline"
  | "no-card"
  | "seed-unreadable"
  | "spotify-auth"
  | "failed";

// `code` on a refused request's JSON body (400 / 401 / 403 / 429 / 500
// before any stream starts), beside its `error` line.
export type RefusalCode =
  | "invalid"
  | "locked"
  | "cross-site"
  | "curator-offline"
  | "cap-mixtape"
  | "cap-refine"
  | "cap-replace"
  | "cap-account"
  | "cap-network"
  | "cap-everyone"
  | "cap-save";

type RunError = {
  message?: string;
  detail?: string;
  quota?: boolean;
  outage?: boolean;
  code?: RunFailureCode;
  phase?: RunPhase;
  // the run was given back to the visitor's daily allowance (a failure on
  // our side, server/runCaps.ts refundsRun); sent only when true
  refunded?: boolean;
} | null;

// SSE payloads, per stream, as [event, data] tuples — a discriminated tuple
// union, so narrowing on the event name types the data in the callback.
// Events the client ignores ("seeded", "resolving") are listed for honesty.
export type GenerateStreamEvent =
  | ["seeding", { name?: string } | null]
  | ["seeded", { count: number; total: number } | null]
  | ["curating", { prompt?: string } | null]
  | ["round", RoundStarted]
  | ["rounded", RoundEnded]
  | ["search", SearchAsked]
  | ["searched", SearchAnswered]
  | ["track", { index: number; artist: string; title: string }]
  | ["curated", { count: number; title: string; rounds?: number } | null]
  | ["resolving", { index: number; artist: string; title: string } | null]
  | ["resolved", { index: number; resolved: boolean }]
  | ["done", { card?: MixCard; verified?: number; trace?: RunTrace } | null]
  | ["error", RunError];

export type AdjustStreamEvent =
  | ["adjusting", { adjustment?: string } | null]
  | ["round", RoundStarted]
  | ["rounded", RoundEnded]
  | ["search", SearchAsked]
  | ["searched", SearchAnswered]
  | ["change", { index: number; artist: string; title: string }]
  | ["adjusted", { count: number; rounds?: number } | null]
  | ["resolving", { index: number; artist: string; title: string } | null]
  | ["resolved", { index: number; resolved: boolean }]
  | ["done", { card?: MixCard; verified?: number; trace?: RunTrace } | null]
  | ["error", RunError];

export type SaveStreamEvent =
  | ["creating", { name?: string } | null]
  | ["adding", { count?: number } | null]
  // saved: the server followed the playlist straight into the caller's own
  // library (connected accounts only); everyone else keeps it with one tap
  | ["done", { playlistUrl?: string; playlistId?: string; saved?: boolean } | null]
  // code: the one cause. playlist: what this attempt left on Spotify —
  // "none"; "discarded" (made in the Mixtape account, adding songs failed,
  // then deleted as best the server could — not confirmable, never in the
  // visitor's library); "exists" (with playlistUrl / playlistId, and saved:
  // already followed into the caller's library)
  | [
      "error",
      {
        message?: string;
        detail?: string;
        code?: "quota" | "spotify-auth" | "save-failed";
        playlist?: "none" | "discarded" | "exists";
        playlistUrl?: string | null;
        playlistId?: string;
        saved?: boolean;
      } | null,
    ];

// ── the owner's runs page (/runs) ──────────────────────────────
// The snapshot GET /api/runs sends (server/runsBook.ts). Declared here, not
// imported, for the same reason as the card above; server/test/runsBook.types.test.ts
// fails the typecheck if the two drift.
export type BookRunKind = "new" | "refine";
export type BookRunStatus = "running" | "done" | "failed" | "stopped" | "interrupted";
export type BookSearchOutcome = "results" | "repeat-cap" | "budget" | "failed" | "quota";
export type BookCall = { n: number; at: number; ms?: number; searches?: number; committed?: boolean; failed?: boolean };
export type BookSearch = {
  id: number;
  query: string;
  at: number;
  ms?: number;
  waitMs?: number;
  callMs?: number;
  cached?: boolean;
  count?: number;
  outcome?: BookSearchOutcome;
};
export type BookSplit = { modelMs: number; searchMs: number; checkMs: number; otherMs: number };
export type BookRun = {
  id: string;
  kind: BookRunKind;
  startedAt: number;
  status: BookRunStatus;
  code?: string;
  phase?: RunPhase;
  lastAt: number;
  durationMs?: number;
  prompt: string;
  calls: BookCall[];
  searches: BookSearch[];
  searchCount: number;
  checkAt?: number;
  checkMs?: number;
  written: number;
  checked: number;
  verified: number;
  tokensIn?: number;
  tokensOut?: number;
  model?: string;
  cost?: number;
  split?: BookSplit;
};
export type BookDist = { n: number; p50: number | null; p95: number | null; max: number | null };
export type BookSummary = {
  from: number;
  started: number;
  running: number;
  done: number;
  failed: number;
  stopped: number;
  successRate: number | null;
  stopRate: number | null;
  timeToCard: BookDist;
  model: BookDist;
  spotify: BookDist;
  modelShare: number | null;
  cost: { n: number; p50: number | null; total: number | null; tokensInP50: number | null; tokensOutP50: number | null };
  buckets: { at: number; done: number; failed: number; stopped: number; running: number }[];
  bucketMs: number;
  failures: { code: string; n: number; lastAt: number; phase?: RunPhase }[];
  refusals: { code: string; n: number }[];
  searches: {
    runs: number;
    total: number;
    cached: number;
    answered: number;
    outcomes: Record<BookSearchOutcome, number>;
    perRun: BookDist;
    liveCall: BookDist;
  };
};
export type RunsWindow = "hour" | "today" | "all";
export type RunsKindFilter = "all" | BookRunKind;
export type RunsSnapshot = {
  rev: number;
  now: number;
  model: string;
  price: { inputPerMTok: number; outputPerMTok: number } | null;
  recent: BookRun[];
  points: {
    id: string;
    kind: BookRunKind;
    status: BookRunStatus;
    startedAt: number;
    durationMs: number | null;
    split: BookSplit | null;
  }[];
  summary: Record<RunsWindow, Record<RunsKindFilter, BookSummary>>;
  kept: { runs: number; max: number; since: number | null };
};
