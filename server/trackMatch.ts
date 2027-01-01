// Is this Spotify record the song on the card? Everything pure about that
// question: how names are compared, what counts as a match, and what to search
// for. spotify.ts does the searching.

// One Spotify record as the search cache keeps it (trimItem in spotify.ts).
// Only the name is certain: a record cached before a field was added lacks it.
interface CatalogTrack {
  name: string;
  uri?: string;
  artists?: { name: string }[];
  external_urls?: { spotify?: string | null };
  duration_ms?: number | null;
  isrc?: string | null;
  track_number?: number | null;
  album?: {
    name?: string;
    release_date?: string;
    album_type?: string | null;
    total_tracks?: number | null;
    images?: { url: string }[];
  };
}

// Hebrew points, Arabic vowel marks and emoji variation selectors: the same
// word is written with or without them. The Hebrew hyphen (U+05BE) is not one.
const OPTIONAL_MARKS = /[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7\u064b-\u0652\ufe00-\ufe0f]/g;

function normalize(s: unknown): string {
  return String(s)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // strip diacritics
    .replace(/\(.*?\)|\[.*?\]/g, " ") // drop parentheticals like (Remastered)
    .replace(/&/g, " and ") // "&" ≈ "and"
    .replace(OPTIONAL_MARKS, "")
    .normalize("NFC") // NFD also took apart whole letters: ガ, أ, all of Korean
    // keep every script's letters and vowel signs (marks, in Hindi and Thai),
    // not just a-z — a Hebrew (or Japanese, or Cyrillic) title normalized to ""
    // can never verify, no matter what Spotify returns
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// One name, however it is spelled: "Don't" and "Dont", "T.N.T." and "TNT". A
// name of symbols only ("!!!") normalizes to nothing and is compared as written.
const nameKey = (s: string) => normalize(s).replace(/ /g, "") || s.trim().toLowerCase();
const sameName = (a: string, b: string) => nameKey(a) !== "" && nameKey(a) === nameKey(b);

// The share of words two names have in common. Symbols are not words.
function sharedWords(a: string, b: string): number {
  const words = (s: string) => new Set(normalize(s).split(" ").filter(Boolean));
  const ta = words(a);
  const tb = words(b);
  let common = 0;
  for (const t of ta) if (tb.has(t)) common++;
  return common / Math.max(ta.size, tb.size, 1);
}

// Strip parenthetical suffixes and trailing feat./ft./featuring segments.
// "Krizz Kaliko ft. Tech N9ne" → "Krizz Kaliko"
// "Look at Me Now (verse)"     → "Look at Me Now"
function stripSuffixes(s: unknown): string {
  return String(s)
    .replace(/\(.*?\)|\[.*?\]/g, " ")
    .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.*$/i, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// "with" names a guest in an artist's name only: "Stay With Me" is a whole title.
const primaryArtist = (artist: string) => stripSuffixes(artist.replace(/\s+with\s+.*$/i, ""));

// The words that make Spotify's dash tail a version, "Harvest - 2009 Remaster".
// Any other tail can be part of the title, "Blue - Part 2".
const VERSION =
  /\b(?:remaster\w*|version|edition|remix|mix|edit|live|mono|stereo|acoustic|demo|instrumental|unplugged|sessions?|singles?|bonus|from|extended|stripped|sped up|slowed|(?:re-?)?recorded)\b/i;

// The song without its version and its guests.
function songTitle(title: string): string {
  const parts = title.split(/(?= [-–—] )/);
  while (parts.length > 1 && VERSION.test(parts.at(-1)!)) parts.pop();
  return stripSuffixes(parts.join("")) || title;
}

// The words in brackets count too: they can be half of the name, "Don't You
// (Forget About Me)". A name of brackets only, "( )", stays as it is.
const withBracketWords = (title: string) => title.replace(/[()[\]]/g, " ").trim() || title;

// A title up to its dash. A numbered part belongs to the name, "Blue - Part 2".
const beforeDash = (title: string) => title.split(/ [-–—] (?!(?:part|pt)\b)/i)[0]!;

// The same song: in another version, with its guests named, or without the
// brackets. If only one of the two has a dash tail, any tail will do: "Infiel -
// Ao Vivo" is "Infiel".
function sameTitle(a: string, b: string): boolean {
  const same = (x: string, y: string) =>
    sameName(songTitle(x), songTitle(y)) || sameName(x, beforeDash(y)) || sameName(beforeDash(x), y);
  return same(a, b) || same(withBracketWords(a), withBracketWords(b));
}

// How close two titles are. 1: the same words. 0.85: the same song. Else the
// words they share, which is all that one title inside another gets: "Girl" is
// not "Another Girl".
function similarity(a: string, b: string): number {
  if (sameName(withBracketWords(a), withBracketWords(b))) return 1;
  return sameTitle(a, b) ? 0.85 : sharedWords(songTitle(a), songTitle(b));
}

const MATCH_THRESHOLD = 0.55;

// A tribute act carries the name of the act it plays.
const TRIBUTE = /\b(?:tribute|karaoke|covers?)\b/;

// How close two artist names are. One inside the other counts as whole words
// ("The Beatles", "Beatles"), never as part of a word: "Sia" is in "Asia".
function artistSimilarity(a: string, b: string): number {
  if (sameName(a, b)) return 1;
  const [na, nb] = [normalize(a), normalize(b)];
  if (!na || !nb || TRIBUTE.test(na) !== TRIBUTE.test(nb)) return 0;
  if (` ${na} `.includes(` ${nb} `) || ` ${nb} `.includes(` ${na} `)) return 0.85;
  return sharedWords(a, b);
}

// Featured-artist-tolerant artist score: the curated artist counts as a match
// if it is ANY of the candidate's artists (or the joined list), and a curated
// "X ft. Y" also matches on its primary artist X alone.
function artistScore(itemArtists: { name: string }[] | undefined, curatedArtist: string): number {
  const names = (itemArtists || []).map((a) => a.name);
  const candidates = names.length > 1 ? names.concat(names.join(" ")) : names;
  const variants = [curatedArtist, primaryArtist(curatedArtist)];
  let best = 0;
  for (const v of variants) {
    for (const c of candidates) {
      const s = artistSimilarity(c, v);
      if (s > best) best = s;
    }
  }
  return best;
}

// Search strategies, tried in order until one produces a confident match:
// 1. field-filtered as curated, 2. plain free text, 3. normalized variant
// (parenthetical / feat. suffixes and punctuation stripped).
function buildQueries(track: { artist: string; title: string }): { strategy: string; q: string }[] {
  // `"` inside a value terminates the field filter early and malforms the query
  const fArtist = String(track.artist).replace(/"/g, "");
  const fTitle = String(track.title).replace(/"/g, "");
  const raw = [
    { strategy: "field", q: `artist:"${fArtist}" track:"${fTitle}"` },
    { strategy: "plain", q: `${track.artist} ${track.title}` },
    {
      strategy: "normalized",
      q: `${normalize(primaryArtist(track.artist))} ${normalize(stripSuffixes(track.title))}`.trim(),
    },
  ];
  const seen = new Set<string>();
  return raw.filter(({ q }) => {
    if (!q.trim() || seen.has(q)) return false;
    seen.add(q);
    return true;
  });
}

// A candidate must show SOME artist overlap — a perfect title with a wrong
// artist (covers, karaoke, same-name songs) must never count as a match,
// or hallucinated tracks silently "resolve" to the wrong record.
const ARTIST_FLOOR = 0.3;
// The same for titles: the right artist alone is worth 0.4, so another of their
// songs that shares two small words would pass MATCH_THRESHOLD.
const TITLE_FLOOR = 0.6;

// A memory-only match needs a HIGHER bar than a live search.
//
// MATCH_THRESHOLD is calibrated for Spotify's own relevance ranking, where the
// candidates are the ones Spotify chose for this query. The title index has no
// such ranking — its candidates are whatever any earlier search happened to
// surface. A grazing 0.56 from memory would permanently block a live search
// that would have scored 0.95. Genuine memory hits (the model copied Spotify's
// exact spelling, which is what it is instructed to do) score ~1.0, so this
// costs essentially nothing and closes the grazing case.
const MEMORY_ACCEPT_THRESHOLD = 0.8;

// ── candidate scoring ────────────────────────────────────────

interface Candidate {
  item: CatalogTrack;
  score: number;
  strategy: string;
}

// Score a batch of search results against a curated track. Pure — the caller
// merges. `best` respects both floors; `bestAny` ignores them and exists only so
// a failure can be logged honestly ("best 0.42") instead of as "no results".
function rank(
  items: CatalogTrack[],
  track: { artist: string; title: string },
  strategy: string
): { best: Candidate | null; bestAny: Candidate | null } {
  let best: Candidate | null = null;
  let bestAny: Candidate | null = null;
  for (const item of items) {
    const titleScore = similarity(item.name, track.title);
    const aScore = artistScore(item.artists, track.artist);
    const score = 0.6 * titleScore + 0.4 * aScore;
    if (!bestAny || score > bestAny.score) bestAny = { item, score, strategy };
    if (titleScore >= TITLE_FLOOR && aScore >= ARTIST_FLOOR && (!best || score > best.score)) {
      best = { item, score, strategy };
    }
  }
  return { best, bestAny };
}

function better(a: Candidate | null, b: Candidate | null): Candidate | null {
  if (!a) return b;
  if (!b) return a;
  return b.score > a.score ? b : a;
}

export type { Candidate, CatalogTrack };
export {
  normalize,
  nameKey,
  sameTitle,
  similarity,
  stripSuffixes,
  artistScore,
  buildQueries,
  rank,
  better,
  MATCH_THRESHOLD,
  ARTIST_FLOOR,
  MEMORY_ACCEPT_THRESHOLD,
};
