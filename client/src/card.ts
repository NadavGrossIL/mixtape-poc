// What the card screen computes from a card, kept out of the components so it
// is unit-tested under Node (server/test/card.test.ts): track identity, the
// drag-to-reorder move, the copyable song list, the search fallback link,
// the verified count and the accent ink.

import type { Accent, MixCard, Track } from "./types.ts";

// Identity for a track. Not guaranteed unique: a repeated curated track, or
// two entries resolving to the same URI, would collide.
export const trackId = (t: Track) => t.spotifyUri || `${t.artist}—${t.title}`;

// The songs a refine or a replace put on the card: the identity of every row
// of `after` that is not the song `before` had in that place. Identities, not
// positions, so the "new" mark follows its song when the card is reordered.
export function changedTrackIds(before: MixCard, after: MixCard): string[] {
  return after.tracks
    .filter((t, i) => {
      const was = before.tracks[i];
      return !was || trackId(was) !== trackId(t);
    })
    .map(trackId);
}

// The song each of those rows replaced, for the row's "was:" line
// (2026-11-29). Paired by position at the moment the refine lands — the only
// moment positions hold, since the card was sent and came back in the same
// order — and kept by the new song's identity, so the line follows its row
// through a later drag the way the "new" tag does. A row `before` did not
// have replaced nothing and gets no pair.
export interface ReplacedSong {
  id: string;
  was: { artist: string; title: string };
}
export function replacedSongs(before: MixCard, after: MixCard): ReplacedSong[] {
  return after.tracks.flatMap((t, i) => {
    const was = before.tracks[i];
    if (!was || trackId(was) === trackId(t)) return [];
    return [{ id: trackId(t), was: { artist: was.artist, title: was.title } }];
  });
}

// What the card says about Spotify's check, said once and on the card itself
// (2026-11-29): the waiting screen ticks each row "✓ on Spotify", then the
// card used to land with that proof gone. From the tracks' own `resolved`
// flags, so a restored or shared card says it too. "found", never "on
// Spotify": the save note under it says the playlist is "not on Spotify yet".
export function foundOnSpotify(tracks: Track[]): string {
  const found = verifiedCount(tracks);
  if (found === tracks.length) return `all ${found} found on Spotify`;
  return `${found} of ${tracks.length} found on Spotify`;
}

// Where those songs sit on the card now (0-based), for "changed 02, 05".
export function positionsOf(card: MixCard, ids: string[]): number[] {
  return card.tracks.flatMap((t, i) => (ids.includes(trackId(t)) ? [i] : []));
}

// Sortable/key id, made unique by position. Computed from the card's current
// order at render time — dnd-kit snapshots items at drag start, so ids stay
// stable for the duration of a drag, and the positional suffix makes the
// drag-end indexOf lookup exact even with duplicate tracks.
export const sortableId = (t: Track, i: number) => `${trackId(t)}#${i}`;

// The card with the dragged row (activeId) moved to where it was dropped
// (overId), both sortableIds. A copy of dnd-kit's arrayMove, so this file
// stays free of it: a new card and a new tracks array every time, which the
// row-refocus effect relies on to run after a reorder.
export function reorderTracks(card: MixCard, activeId: string, overId: string): MixCard {
  const ids = card.tracks.map(sortableId);
  const from = ids.indexOf(activeId);
  const to = ids.indexOf(overId);
  const tracks = card.tracks.slice();
  // arrayMove reads the length before it removes the row
  const at = to < 0 ? tracks.length + to : to;
  const moved = tracks.splice(from, 1)[0];
  if (moved !== undefined) tracks.splice(at, 0, moved);
  return { ...card, tracks };
}

// The card's tracks as plain lines — for anyone who wants to own a copy
// (paste into a new playlist, or search them on another service).
export function trackListText(tracks: Track[]): string {
  return tracks
    .filter((t) => t.resolved)
    .map((t) => `${t.artist} — ${t.title}`)
    .join("\n");
}

// where an unverified track's row points: a Spotify search for it
export const spotifySearchUrl = (t: Track) =>
  `https://open.spotify.com/search/${encodeURIComponent(t.artist + " " + t.title)}`;

// how many of the tracks Spotify confirmed
export const verifiedCount = (tracks: Track[]) => tracks.filter((t) => t.resolved).length;

// The run receipt beside a laptop's card (RunReceipt.tsx): what making it
// took, from the generate run's own record. `made` is the card that run
// delivered, `card` the one on screen now; null when there is no run to
// report (a card restored after a reload or Back has none) or it wrote no
// songs. Every count is the first version's, which stays true after a
// refine; `refined` says the songs on screen are no longer exactly those, so
// the heading can say "the first version". By identity, so a reorder is not
// a refine (2026-11-29). How many Spotify found is the card's own line now
// (foundOnSpotify), so the receipt no longer says it a second time.
export interface RunReceipt {
  refined: boolean;
  searches: number;
  written: number;
}
export function runReceipt(
  searches: readonly string[],
  logTracks: readonly unknown[],
  made: MixCard | null,
  card: MixCard
): RunReceipt | null {
  // the log is sparse until every song lands: count the slots that did
  const written = logTracks.filter(Boolean).length;
  if (!made || written === 0) return null;
  const songs = (c: MixCard) => c.tracks.map(trackId).sort().join("\n");
  return {
    refined: songs(made) !== songs(card),
    searches: searches.length,
    written,
  };
}

// Color tokens live in styles/tokens.css. This map is the per-mixtape accent,
// darkened per hue to hold ≥4.5:1 contrast as ink on the cream card.
// Record<string, string>: the accent name arrives from the server, and the
// lookup below already falls back to ember for anything unknown — including
// cards curated before the Clay Wall palette, whose accent names no longer exist.
// `satisfies`: every accent the curator can pick has an ink, so a new one
// cannot be forgotten here.
const ACCENT_INK: Record<string, string> & { ember: string } = {
  ember: "#a83a0a",
  rose: "#a92e5c",
  plum: "#6a3a86",
  cobalt: "#2f5aa8",
  forest: "#237a4a",
  rust: "#7a5518",
} satisfies Record<Accent, string>;

export function accentInkFor(card: MixCard | null): string {
  return card
    ? ACCENT_INK[card.accent] || ACCENT_INK.ember
    : ACCENT_INK.ember;
}
