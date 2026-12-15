// Replacing one song: what the model is told, and when the song it delivers
// cannot go on the card. Pure. The run itself is replaceTrack in curator-lc.ts.

import { NO_REF, fence, isFilled, toTrackList } from "../curator.ts";
import type { MixtapeCard } from "../curator.ts";
import { MAX_CATALOG_FIELD_CHARS, normalize, refOf, stripSuffixes } from "../spotify.ts";

// What the pick depends on and no more: the request, the mood, and the songs in
// order (what not to repeat, and the neighbors to fit between). The notes stay
// out, unlike adjustMessage's: none of them is this run's to keep or rewrite.
//
// The row is named by its slot only: its artist and title are text the browser
// sent, and they are already inside the fence.
function replaceMessage(card: MixtapeCard, position: number): string {
  const current = {
    title: card.title,
    vibe: card.vibe,
    tracks: card.tracks.map((t, i) => ({ slot: `track${i + 1}`, artist: t.artist, title: t.title })),
  };
  return (
    `Original prompt:\n${fence("listener_prompt", card.prompt || "")}\n` +
    `The mixtape as the listener has it now (JSON):\n${fence("current_mixtape", JSON.stringify(current))}\n\n` +
    `Replace the track in slot track${position + 1} with a different song:\n` +
    "- It must not be the song it replaces, nor any other song on the mixtape — " +
    "a remaster, a live take or another version of one of those is still the same song.\n" +
    "- It must come from a search result, with that row's ref copied into its ref field.\n" +
    "- Its note follows the same rules as any note: shown facts, staked lore, or " +
    "a vivid image of the sound — no guessed specifics. Max 18 words.\n" +
    "Then call replace_track with that one track."
  );
}

// ── same song? ─────────────────────────────────────────────────
//
// The song, not the record: one song has a ref per release, and the same
// title comes back re-capitalised, without its accents, or with a version
// glued on. normalize and stripSuffixes (spotify.ts) cover case, accents,
// brackets and "feat."; what they leave is Spotify's dash tail, "Harvest -
// 2009 Remaster". A tail that names no version ("Blue - Part 2") is part of
// the title and stays.
//
// The artist has to overlap too, so a cover by somebody else is a different
// song. When in doubt this says "same": a wrong yes costs one more pick, a
// wrong no puts a song on the card twice.
const VERSION =
  /( [-–—] (?:(?! [-–—] ).)*\b(?:remaster\w*|version|edition|remix|mix|edit|live|mono|stereo|acoustic|demo|instrumental|unplugged|sessions?|singles?|bonus|from|extended|stripped|sped up|slowed|(?:re-?)?recorded)\b(?:(?! [-–—] ).)*)+$/i;
const CREDIT = /[,;&+()[\]]|\s(?:and|x|vs\.?|with|feat\.?|ft\.?|featuring)\s/i;

type Named = { artist: string; title: string };

// Spaces go as well ("Don't" / "Dont"). A name that is all punctuation ("!!!")
// normalizes to nothing and is compared as written.
const key = (s: string) => normalize(s).replace(/ /g, "") || s.trim().toLowerCase();
const titleKey = (title: string) => key(stripSuffixes(title.replace(VERSION, "")) || title);
const artistKeys = (artist: string) =>
  artist
    .split(CREDIT)
    .map((name) => name.trim().replace(/^the\s+/i, ""))
    .filter(Boolean)
    .map(key);

// The card's text is the browser's and the patterns above are quadratic on
// crafted input (seconds at the body limit), so names are cut first, at the
// length the model is shown them (spotify.ts clipField).
const clip = ({ artist, title }: Named): Named => ({
  artist: artist.slice(0, MAX_CATALOG_FIELD_CHARS),
  title: title.slice(0, MAX_CATALOG_FIELD_CHARS),
});

function sameSong(one: Named, other: Named): boolean {
  const a = clip(one);
  const b = clip(other);
  if (titleKey(a.title) !== titleKey(b.title)) return false;
  const theirs = new Set(artistKeys(b.artist));
  return artistKeys(a.artist).some((name) => theirs.has(name));
}

// "Artist, Artist — Title", as spotify.ts resolveTrack writes it.
function matched(name: string | undefined): Named[] {
  const at = name?.indexOf(" — ") ?? -1;
  return at === -1 ? [] : [{ artist: name!.slice(0, at), title: name!.slice(at + 3) }];
}

// The card already holds one of these names, or the record behind `ref`.
function repeatOf(card: MixtapeCard, position: number, ref: string, names: Named[]): string | null {
  const at = card.tracks.findIndex(
    (row) =>
      (ref && (row.ref === ref || refOf({ uri: row.spotifyUri }) === ref)) ||
      [row, ...matched(row.matchedName)].some((r) => names.some((n) => sameSong(n, r)))
  );
  if (at === -1) return null;
  return at === position
    ? "it is the same song as the one being replaced — pick a different song"
    : `that song is already on the mixtape, as track ${at + 1} — pick a different song`;
}

// Why the delivered track cannot take the row at `position`, or null. Never
// waived, however late in the run. The reason goes back to the model, so it
// names rows by slot and quotes nothing from the card.
//
// `input` is { tracks } with only `position` filled in: the shape the
// note-facts gate reads (curator.ts makeGroundingGate), so its reasons name
// the right track number. `lookup` finds the record behind a ref: the model
// can write one song and quote another's ref, so both are compared.
//
// No record, no replace. With Spotify search down the model falls back on
// memory, and that would trade a checked song for one nobody checked.
function replacementGap(
  card: MixtapeCard,
  position: number,
  input: Record<string, unknown>,
  lookup: (ref: string) => any | null
): string | null {
  const t = toTrackList(input.tracks)[position];
  if (!t || !isFilled(t.artist) || !isFilled(t.title) || !isFilled(t.note)) {
    return "the track had a missing or placeholder artist, title or note";
  }
  const ref = typeof t.ref === "string" && t.ref !== NO_REF ? t.ref : "";
  const record = ref ? lookup(ref) : null;
  const names: Named[] = [t];
  if (record) {
    names.push({ artist: (record.artists ?? []).map((a: any) => a.name).join(", "), title: String(record.name ?? "") });
  }
  return (
    repeatOf(card, position, ref, names) ??
    (record ? null : "its ref is not a row a search returned — pick a song from the search results and copy that row's ref")
  );
}

// The last word, once Spotify has matched the song: the name the model wrote
// can belong to another record than the ref it quoted, so the match can still
// be a song on the card, or nothing at all.
function resolvedGap(card: MixtapeCard, position: number, row: MixtapeCard["tracks"][number]): string | null {
  if (!row.resolved) return "Spotify could not find the song";
  return repeatOf(card, position, refOf({ uri: row.spotifyUri }), matched(row.matchedName));
}

export { replaceMessage, replacementGap, resolvedGap, sameSong };
