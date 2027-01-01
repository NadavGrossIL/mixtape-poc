// Is this Spotify record the song on the card? Everything pure about that
// question: how names are compared, what counts as a match, and what to search
// for. spotify.ts does the searching and re-exports all of this.

function normalize(s: unknown): string {
  return String(s)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // strip diacritics
    .replace(/\(.*?\)|\[.*?\]/g, " ") // drop parentheticals like (Remastered)
    .replace(/&/g, " and ") // "&" ≈ "and"
    // keep every script's letters, not just a-z — a Hebrew (or Japanese, or
    // Cyrillic) title normalized to "" scores 0 against anything, so the
    // track can never verify no matter what Spotify returns
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function similarity(a: string, b: string): number {
  const na = normalize(a);
  const nb = normalize(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (na.includes(nb) || nb.includes(na)) return 0.85;
  const ta = new Set(na.split(" "));
  const tb = new Set(nb.split(" "));
  let common = 0;
  for (const t of ta) if (tb.has(t)) common++;
  return common / Math.max(ta.size, tb.size);
}

const MATCH_THRESHOLD = 0.55;

// Strip parenthetical suffixes and trailing feat./ft./featuring/with segments.
// "Krizz Kaliko ft. Tech N9ne" → "Krizz Kaliko"
// "Look at Me Now (verse)"     → "Look at Me Now"
function stripSuffixes(s: unknown): string {
  return String(s)
    .replace(/\(.*?\)|\[.*?\]/g, " ")
    .replace(/\s+(?:feat\.?|ft\.?|featuring|with)\s+.*$/i, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Featured-artist-tolerant artist score: the curated artist counts as a match
// if it is ANY of the candidate's artists (or the joined list), and a curated
// "X ft. Y" also matches on its primary artist X alone.
function artistScore(itemArtists: { name: string }[] | undefined, curatedArtist: string): number {
  const names = (itemArtists || []).map((a) => a.name);
  const candidates = names.length > 1 ? names.concat(names.join(" ")) : names;
  const variants = [curatedArtist, stripSuffixes(curatedArtist)];
  let best = 0;
  for (const v of variants) {
    for (const c of candidates) {
      const s = similarity(c, v);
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
      q: `${normalize(stripSuffixes(track.artist))} ${normalize(stripSuffixes(track.title))}`.trim(),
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
  item: any;
  score: number;
  strategy: string;
}

// Score a batch of search results against a curated track. Pure — the caller
// merges. `best` respects ARTIST_FLOOR; `bestAny` ignores it and exists only so
// a failure can be logged honestly ("best 0.42") instead of as "no results".
function rank(
  items: any[],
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
    if (aScore >= ARTIST_FLOOR && (!best || score > best.score)) {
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

export type { Candidate };
export {
  normalize,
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
