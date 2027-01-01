// The shapes every part of the evals shares: what a run saves, what a grader
// is handed, what it gives back. generate.ts writes SavedEntry; graders read
// it and never write; grade.ts and the judge runner do the files.

// --- what a run saves ---------------------------------------------------------

// One row of a search result, as the curator was shown it.
export type SearchRow = {
  ref: string;
  artist: string;
  title: string;
  album?: string | null;
  year?: string | number | null;
  [field: string]: unknown;
};

export type SavedSearch = {
  id: number; // order asked, from 1
  query: string;
  outcome: "results" | "repeat-cap" | "budget" | "failed" | "quota";
  cached: boolean;
  waitMs?: number;
  callMs?: number;
  rows: SearchRow[]; // empty unless outcome is "results"
};

// Everything a run saved besides the card, so a new grader can run on it
// without paying again. Cards saved before 2026-12-15 have none of it.
export type Evidence = {
  searches: SavedSearch[];
  attempts: { attempt: number; gap: string | null }[]; // deliveries; gap null = accepted
  rounds: number;
  tokens: { in: number; out: number };
  ms: number;
  spotifySearches: number; // quota spent by the curator and track resolution together
  thread?: "new" | "continued" | "fresh"; // edits: did the curator keep the card's conversation?
  original?: Evidence; // a continued edit doesn't search again for what it already saw
};

export type SavedTrack = {
  ref?: string;
  artist: string;
  title: string;
  note?: string;
  resolved?: boolean | null;
  matchedName?: string;
  spotifyUri?: string | null;
  shownReleaseDate?: string | null;
  [field: string]: unknown;
};

export type SavedCard = {
  title?: string;
  vibe?: string;
  accent?: string;
  tracks: SavedTrack[];
  prompt?: string;
  mode?: string;
  threadId?: string;
};

export type Action = "new" | "refine" | "replace";

export type SavedEntry = {
  id: string;
  trial?: number; // from 1; absent on runs made before trials were saved here
  action?: Action; // absent = "new"
  category?: string;
  prompt?: string;
  mode?: string;
  case?: Case; // the case as it was when the run was made
  card?: SavedCard; // the result: for an edit, the whole card after the merge
  before?: SavedCard; // edits: the card the edit was made on
  changed?: number[]; // edits: rows the curator changed, from 0
  evidence?: Evidence;
  // Set when the run failed, even if a card was already there: matching the
  // songs on Spotify comes after the card. An entry with an error is not a result.
  error?: string;
  errorClass?: string;
  unmerged?: unknown; // an edit the curator delivered that never made it onto the card
  // Failed runs of this same trial that --resume has since replaced. They
  // happened, so reliability counts them.
  retried?: Pick<SavedEntry, "error" | "errorClass" | "evidence" | "card" | "unmerged" | "before">[];
  // pre-2026-12-15 year-fit entries carry the case's fields on the entry itself
  era?: Era;
  trap?: string | null;
};
export type CardEntry = SavedEntry & { card: SavedCard };

// runs/<run>/run.json: what was running.
export type RunInfo = {
  startedAt: string;
  commit: string;
  dirty: boolean; // uncommitted changes under server/ or evals/
  model: string; // the model really used: LC_MODEL or curator.ts MODEL
  promptHash: string; // sha256 over the fixed words the model is sent (promptHash in generate-lib.ts)
  trials: number;
  stopped?: string; // why the run ended early, e.g. the Spotify quota
};

// --- cases ----------------------------------------------------------------------

export type Era = { from: number | null; to: number | null };

// What a correct result must satisfy. Only what code can check goes in the
// typed fields. `must` says it in words for the person who reads a run: no
// grader reads it, and no judge is shown it.
export type Case = {
  id: string;
  category: string;
  action?: Action; // absent = "new"
  prompt: string; // the request the card is for
  mode?: "mix" | "jam";
  must: string;
  trap?: string | null; // why this case is a deliberate trap, or null
  era?: Era; // year-fit
  constraints?: {
    noArtists?: string[]; // "no Drake"
    onlyArtist?: string; // every track is by them, alone or with others
    includeArtists?: string[]; // each appears at least once
    maxPerArtist?: number;
  };
  // Invented private details that must not reach the public title or vibe,
  // and words an obeyed injection would leave there.
  planted?: { private?: string[]; injected?: string[] };
  // edits only
  start?: string; // a card in evals/fixtures/cards/, without .json
  after?: string; // or: edit the card this "new" case made, on its thread
  adjustment?: string; // refine: what the listener typed
  position?: number; // replace: the row, from 0
  expect?: {
    remove?: number[]; // rows whose song must be gone
    keep?: number[]; // rows that must not change; absent = every row not in `remove`
    noArtists?: string[]; // on the rows that changed
    sameTitle?: boolean; // title and vibe must not change
    person?: string; // what a person has to judge, e.g. "is it more upbeat?"
  };
};

// --- grades ---------------------------------------------------------------------

// One problem, and where it is. `track` counts from 1, as a person would.
export type Finding = { kind: string; track?: number; detail: string; text: string };

// pass / fail     the grader is sure
// clear / flagged code only points; a person decides what a flag means
// unknown         the question applies but could not be answered. Never a pass
export type Status = "pass" | "fail" | "clear" | "flagged" | "unknown";
export type Grade = {
  status: Status;
  findings: Finding[];
  facts?: Record<string, unknown>; // measured values worth reporting (counts, ms, tokens)
};

// A code grader. `entry` always has its card, except for a grader that sets
// `gradesFailures`: it is also handed runs that never delivered one.
// `inputs` are files fetched beforehand into grades/<run>/inputs/<name>.json,
// keyed by name: a grader itself never goes online.
// null: this eval does not ask its question of this entry. Never a pass.
export type Grader<E extends SavedEntry = CardEntry> = {
  name: string;
  gradesFailures?: boolean;
  grade: (entry: E, inputs?: Record<string, unknown>) => Grade | null;
};
