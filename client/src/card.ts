// What the card screen computes from a card, kept out of the components so it
// is unit-tested under Node (server/test/card.test.ts): track identity, the
// drag-to-reorder move, the copyable song list, the search fallback link,
// the verified count and the accent ink.

import type { Accent, MixCard, Track } from "./types.ts";
import type { Highlight, RunLog } from "./runLog.ts";
import { displayTitle } from "./displayTitle.ts";
import { foundLegend } from "./messages.ts";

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
// flags, so a restored or shared card says it too. With an unverified song it
// also says what that means for the playlist (messages.ts foundLegend) — the
// note that used to sit under the save button said it a second time.
export function foundOnSpotify(tracks: Track[]): string {
  return foundLegend(verifiedCount(tracks), tracks.length);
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

// What a screen reader hears during a drag (TrackList): the song and its
// place, where dnd-kit alone would read out the ids above. dnd-kit reports
// the row's own place right after the pick-up, so both say the same sentence
// and it is read once.
type DragRow = { id: string | number };
export function dragAnnouncements(tracks: Track[]) {
  const ids = tracks.map(sortableId);
  const say = (verb: string, row: DragRow, over?: DragRow | null) => {
    const t = tracks[ids.indexOf(String(row.id))];
    const place = ids.indexOf(String((over ?? row).id)) + 1;
    return t && `${verb} ${t.artist} — ${displayTitle(t.title, t.artist)}, song ${place} of ${tracks.length}.`;
  };
  return {
    onDragStart: ({ active }: { active: DragRow }) => say("Holding", active),
    onDragOver: ({ active, over }: { active: DragRow; over: DragRow | null }) => say("Holding", active, over),
    onDragEnd: ({ active, over }: { active: DragRow; over: DragRow | null }) => say("Dropped", active, over),
    onDragCancel: ({ active }: { active: DragRow }) => say("Put back", active),
  };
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

// those tracks' Spotify uris in the card's order: what a save makes a playlist
// of, and what a set shared without one is found by
export const verifiedUris = (tracks: Track[]): string[] =>
  tracks.flatMap((t) => (t.resolved && t.spotifyUri ? [t.spotifyUri] : []));

// ── takes and the run record (2026-11-29, design spec §A–B) ──
// Run logs live beside the card in App state (runLog.ts says why); these
// read them against the card on screen.

// "05 Earth, Wind & Fire — September": the song now keyed `key`, at its
// place on this card, in display titles; null when it is no longer on it
export function cardTrackLabel(card: MixCard | null, key: string): string | null {
  if (!card) return null;
  const i = card.tracks.findIndex((t) => trackId(t) === key);
  if (i === -1) return null;
  const t = card.tracks[i]!;
  return `${String(i + 1).padStart(2, "0")} ${t.artist} — ${displayTitle(t.title, t.artist)}`;
}

// The card rows a highlight lights (the run panel's linked hover): a song's
// own key, or every song a search produced in that take (its sources, joined
// to card keys when the take's card arrived). Empty until `done` supplies
// sources: nothing is guessed mid-run.
export function tracedKeys(runs: readonly RunLog[], h: Highlight): string[] {
  if (!h) return [];
  if (h.kind === "track") return [h.key];
  const log = runs.find((r) => r.take === h.take);
  if (!log?.sources) return [];
  // a source whose index isn't a real song place, or whose `from` isn't a
  // list, lights nothing (2026-11-29): an unchecked index is where the panel's
  // "NaN" came from. Same rule as runLog.ts's yieldsOf.
  const keys = log.sources
    .filter((s) => s.source === "search" && isSongIndex(s.index) && Array.isArray(s.from) && s.from.includes(h.id))
    .flatMap((s) => (typeof log.trackKeys[s.index] === "string" ? [log.trackKeys[s.index]!] : []));
  return [...new Set(keys)];
}

const isSongIndex = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 64;

// the prompt line's tail for the refine notes behind the card (notesBehind in
// refineRun.ts): "more instrumental"; "“a”, then “b”"; beyond two, the oldest
// dropped as "+1 earlier"
export function refinedLine(notes: readonly string[]): string | null {
  if (!notes.length) return null;
  if (notes.length === 1) return notes[0]!;
  const last = notes.slice(-2).map((n) => `“${n}”`);
  const earlier = notes.length - 2;
  return (earlier > 0 ? `+${earlier} earlier, ` : "") + last.join(", then ");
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
