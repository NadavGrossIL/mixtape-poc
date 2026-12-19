// What a curator run does around the model, shared by the routes in index.ts
// and evals/generate.ts, so the evals measure what a visitor gets and not a
// copy that drifts. Pure apart from the lookup it is handed. Who may run,
// streaming, metrics and which cards are trusted stay in the routes.
//
// index.ts imports this file directly, so it must never import
// lc/curator-lc.ts: LangChain may only load through curatorLoader.ts.

import type { AdjustDiff } from "./curator.ts";
import { resolvedGap } from "./lc/replaceSong.ts";
import type { SearchBudget } from "./searchBudget.ts";
import type { WireCard, WireTrack } from "./wire.ts";

// Spotify searches one request may spend, across BOTH halves of it. 30 because
// the curator loop keeps its own internal cap of 20 and resolution draws from
// whatever is left, so a request that curates hard still has 10 to verify with,
// and one that curates cheaply can spend more on resolution. The old worst case
// was ~44 — 20 in the loop, then up to 3 query strategies × 8 tracks outside
// any budget at all. searchBudget.ts has the full argument.
const REQUEST_SEARCH_BUDGET = 30;

type NewTrack = AdjustDiff["changes"][number]["track"];
// spotify.ts resolveTracks, or a test's stand-in.
type ResolveTracks = (
  tracks: NewTrack[],
  concurrency?: number,
  onProgress?: (event: string, payload: any) => void,
  signal?: AbortSignal,
  budget?: SearchBudget
) => Promise<WireTrack[]>;

// Resolve ONLY the replacements. `onProgress` hears the place in the list of
// changes, not the row on the card.
function resolveChanges(
  diff: AdjustDiff,
  resolveTracks: ResolveTracks,
  { onProgress, signal, budget }: {
    onProgress?: (event: string, payload: any) => void;
    signal?: AbortSignal;
    budget?: SearchBudget;
  }
): Promise<WireTrack[]> {
  return resolveTracks(diff.changes.map((c) => c.track), 3, onProgress, signal, budget);
}

// The card after the edit. `resolved` is resolveChanges' answer, complete: a
// caller whose run was aborted stops before this. `position` is the row of a
// one-song replace, null for a typed refine; a replace gets one last check for
// a repeat or a song Spotify can't find.
function mergeAdjust(card: WireCard, diff: AdjustDiff, position: number | null, resolved: WireTrack[]): WireCard {
  const gap = position !== null && resolved[0] ? resolvedGap(card, position, resolved[0]) : null;
  if (gap) throw Object.assign(new Error(`replace refused after matching: ${gap}`), { code: "no-card" });
  const tracks = card.tracks.slice();
  diff.changes.forEach((c, i) => {
    // always set: resolution returns one row per change unless aborted
    const row = resolved[i];
    if (row) tracks[c.index] = row;
  });
  return {
    ...card,
    tracks,
    title: diff.title ?? card.title,
    vibe: diff.vibe ?? card.vibe,
    accent: diff.accent ?? card.accent,
    prompt: card.prompt, // the original prompt stays on the card
    // LangChain curator only: the card may have moved to a new memory thread
    ...(diff.threadId ? { threadId: diff.threadId } : {}),
  };
}

export type { ResolveTracks };
export { REQUEST_SEARCH_BUDGET, mergeAdjust, resolveChanges };
