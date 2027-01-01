// The note-facts gate: does a card's note say only what its search result showed?
//
// A track cites the record it was picked from (by ref), so code can refute some
// claims exactly: a year, a length or a moment in the song, an album position,
// "title track". A rule does nothing when the ref is unknown or the record lacks
// the field, because then there is nothing to check against. On the 2026-08-18
// baseline it caught 4 of the 18 invented notes and none of the 70 others.
//
// curator.ts re-exports all of this, so this file must not import curator.ts.

import { formatClock } from "./spotify.ts";
import { normalize, stripSuffixes } from "./trackMatch.ts";

// ── how a delivered card holds its tracks ──

const TRACK_COUNT = 8;

// Eight required keys, not an array: CURATOR_TOOL in curator.ts says why.
const TRACK_KEYS = Array.from({ length: TRACK_COUNT }, (_, i) => `track${i + 1}`);

// What a track's ref says when no search showed the track. `ref` is a required
// field, so without this word the model would have to invent one.
const NO_REF = "none";

// The tracks in card order. A plain array passes through: the one-song replace
// builds one with only its own row filled in.
function toTrackList(tracks: unknown): any[] {
  if (Array.isArray(tracks)) return tracks;
  if (!tracks || typeof tracks !== "object") return [];
  return TRACK_KEYS.map((key) => (tracks as any)[key]).filter(
    (t) => t !== undefined
  );
}

// The part of a Spotify search record the rules read. Any field can be missing:
// the search cache still holds records saved before some of them were kept.
interface CitedRecord {
  name?: string | null;
  duration_ms?: number | null;
  track_number?: number | null;
  album?: {
    name?: string | null;
    release_date?: string | null;
    album_type?: string | null;
    total_tracks?: number | null;
  } | null;
}

// ── years ──

// Wider than real release years on purpose: a note that claims 2093 must be
// caught, not skipped. The evals import extractYears, so both read years alike.
const YEAR_RE = /\b(1[89]\d{2}|20\d{2})\b/g;

function extractYears(note: unknown): string[] {
  return [...String(note ?? "").matchAll(YEAR_RE)].map((m) => m[0]);
}

// ── lengths and moments ──

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
};
// "six minutes", "six aching minutes", "8 minutes": at most one word between,
// so a number further away cannot bind to a stray "minutes".
const WORDED_MINUTES_RE =
  /\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d{1,2})(?:\s+([a-z]+))?\s+minutes?\b/gi;
// "1:50": a length or a moment.
const CLOCK_RE = /\b(\d{1,2}):([0-5]\d)\b/g;

// Next to these words a duration is a moment in the song, not its length:
// "waits eight minutes before the solo". "around" means a moment only before a
// clock ("kick in around 1:50"); "around six minutes" is a length.
const POSITION_BEFORE = new Set(["at", "by", "waits"]);
const POSITION_AFTER = new Set(["before", "into", "past", "in"]);
// These words are checked exactly, with no tolerance: "under two minutes" for a
// 2:17 song is only 17 seconds off, but the direction is wrong.
const DIRECTIONAL = new Set(["under", "over", "nearly", "almost"]);

function wordBefore(text: string, index: number): string {
  const m = /([a-z]+)[^a-z]*$/i.exec(text.slice(0, index));
  return m ? m[1]!.toLowerCase() : "";
}

function wordAfter(text: string, index: number): string {
  const m = /^[^a-z]*([a-z]+)/i.exec(text.slice(index));
  return m ? m[1]!.toLowerCase() : "";
}

// Every duration-shaped claim in a note, with its position for context words.
function durationClaims(
  note: string
): { text: string; seconds: number; start: number; end: number; kind: "worded" | "clock" }[] {
  const claims: { text: string; seconds: number; start: number; end: number; kind: "worded" | "clock" }[] = [];
  for (const m of note.matchAll(WORDED_MINUTES_RE)) {
    const raw = m[1]!.toLowerCase();
    // "one more minute of this" is an idiom about the listener, not the track
    if (raw === "one" && m[2]?.toLowerCase() === "more") continue;
    const minutes = NUMBER_WORDS[raw] ?? Number(raw);
    claims.push({
      text: m[0],
      seconds: minutes * 60,
      start: m.index,
      end: m.index + m[0].length,
      kind: "worded",
    });
  }
  for (const m of note.matchAll(CLOCK_RE)) {
    const end = m.index + m[0].length;
    // "a 2:00 AM confession" is a time of day, not a track length
    if (/^\s*[ap]\.?m\b/i.test(note.slice(end))) continue;
    claims.push({
      text: m[0],
      seconds: Number(m[1]) * 60 + Number(m[2]),
      start: m.index,
      end,
      kind: "clock",
    });
  }
  return claims;
}

// ── album position ──

const OPENER_RE = /\b(?:opens|opener|opening\s+(?:cut|track|song|number))\b/i;
const CLOSER_RE = /\b(?:closes|closer|closing\s+(?:cut|track|song|number))\b/i;

// "(Deluxe)" and the like in an album's name: its total_tracks counts bonus
// tracks at the end, so a claim about the closer cannot be checked. One about
// the opener still can.
const EDITION_RE = /[([][^)\]]*\b(Deluxe|Expanded|Remaster(ed)?|Edition|Bonus|Anniversary)\b[^)\]]*[)\]]/i;

// The same thing after a dash, where Spotify puts it on a song: "We Are Family -
// 1995 Remaster". Every word of the tail has to be on the list and one has to
// name an edition, so "- Live / 1995 Remaster", "- Part 2" and a bare "- 1979"
// stay part of the name. Narrower than trackMatch.ts's VERSION on purpose:
// there a live take is the same song, here it is not the title track.
const EDITION_TAIL_RE =
  /\s[-–—]\s+(?=.*\b(?:remaster(?:ed)?|deluxe|expanded|anniversary|edition)\b)(?:(?:remaster(?:ed)?|deluxe|expanded|anniversary|edition|version|digital|digitally|super|special|the|\d{4}|\d{1,3}(?:st|nd|rd|th))(?:\s+|$))+$/i;

// The words that make "opens" or "closer" a claim about an album. A trailing
// "s" is allowed ("records", "album's").
const ALBUM_WORDS = new Set(["album", "record", "lp", "ep", "debut", "selftitled"]);
// "opens the tape" is about the mixtape itself, which the prompt asks for.
const OBJECT_WORDS = new Set(["tape", "mixtape", "set", "card"]);
// ASCII letters are enough here: the sets it is compared with are English words.
function lettersOnly(token: string): string {
  return token.toLowerCase().replace(/[^a-z]/g, "");
}

function matchesWordSet(token: string, words: Set<string>): boolean {
  const t = lettersOnly(token);
  if (words.has(t)) return true;
  return t.endsWith("s") && words.has(t.slice(0, -1));
}

// A word of the note and where it sits. The note is split once, as a whole, so
// "Opens," stays one word and lone punctuation never takes a place in a window.
type Tok = { raw: string; start: number; end: number };

function tokenize(note: string): Tok[] {
  const toks: Tok[] = [];
  for (const m of note.matchAll(/\S+/g)) {
    const clean = m[0].replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    if (!clean) continue;
    toks.push({ raw: m[0], start: m.index, end: m.index + m[0].length });
  }
  return toks;
}

function tokensAfterMatch(tokens: Tok[], m: RegExpExecArray, n: number): Tok[] {
  const afterStart = m.index + m[0].length;
  const out: Tok[] = [];
  for (const t of tokens) {
    if (t.start < afterStart) continue;
    out.push(t);
    if (out.length === n) break;
  }
  return out;
}

function tokensBeforeMatch(tokens: Tok[], m: RegExpExecArray, n: number): Tok[] {
  const out: Tok[] = [];
  for (let i = tokens.length - 1; i >= 0 && out.length < n; i--) {
    if (tokens[i]!.end > m.index) continue;
    out.unshift(tokens[i]!);
  }
  return out;
}

// A noun ("the album's closer") has its album before it; a verb ("closes ...")
// can name it anywhere in the note.
function isNounForm(matched: string): boolean {
  return /^(?:opener|closer)$/i.test(matched);
}

function hasTapeObject(tokens: Tok[], m: RegExpExecArray, noun: boolean): boolean {
  const near = noun ? tokensBeforeMatch(tokens, m, 3) : tokensAfterMatch(tokens, m, 3);
  return near.some((t) => matchesWordSet(t.raw, OBJECT_WORDS));
}

function hasAlbumWordInWindow(tokens: Tok[], m: RegExpExecArray): boolean {
  const after = tokensAfterMatch(tokens, m, 5);
  const before = tokensBeforeMatch(tokens, m, 3);
  return after.some((t) => matchesWordSet(t.raw, ALBUM_WORDS)) || before.some((t) => matchesWordSet(t.raw, ALBUM_WORDS));
}

// The record's own album name in the note. Before a noun the FULL name has to
// end within three words: its last word alone would match by accident ("2025"
// for "Salon Music 2025", the English "or" for "Disque d'or").
function hasAlbumNameNearby(tokens: Tok[], note: string, item: CitedRecord, m: RegExpExecArray, noun: boolean): boolean {
  const albumNorm = normalize(stripSuffixes(item.album?.name ?? ""));
  if (!albumNorm) return false;
  if (!noun) return normalize(note).includes(albumNorm);
  return tokensBeforeMatch(tokens, m, 3).some((t) => {
    const beforeNorm = normalize(note.slice(0, t.end));
    if (!beforeNorm.endsWith(albumNorm)) return false;
    const cut = beforeNorm.length - albumNorm.length;
    return cut === 0 || beforeNorm[cut - 1] === " "; // a real word boundary, not a mid-word suffix
  });
}

// off/from/on within three words of the keyword names an album, even a wrong
// one ("Closing cut off Memories"). Not after a verb, which takes its album
// without one: "opens on Rhodes chords" is about the sound. And not before a
// small letter after "on" or "closer" ("pulls you closer on every chorus"), or a
// small "the", "an", "their" after the others ("off their Reckoning"), unless it
// is the record's own album: "the opener on folklore".
function hasAlbumLink(tokens: Tok[], note: string, item: CitedRecord, m: RegExpExecArray): boolean {
  if (/^(?:opens|closes)$/i.test(m[0])) return false;
  const own = normalize(stripSuffixes(item.album?.name ?? ""));
  const near = tokensAfterMatch(tokens, m, 4);
  return near.slice(0, 3).some((t, i) => {
    const link = lettersOnly(t.raw);
    if (!/^(?:off|from|on)$/.test(link)) return false;
    const next = near[i + 1];
    if (own && next && `${normalize(note.slice(next.start))} `.startsWith(`${own} `)) return true;
    const idiom = link === "on" || /^closer$/i.test(m[0]) ? /^[a-z]/ : /^(?:an?|the|his|her|their|its)\b/;
    return !idiom.test(next?.raw ?? "");
  });
}

// Is this "opens" or "closer" about an album at all? The mixtape itself comes
// first: "opens the tape" is never an album claim, whatever else the note says.
function albumPositionContext(tokens: Tok[], note: string, item: CitedRecord, m: RegExpExecArray): boolean {
  const noun = isNounForm(m[0]);
  if (hasTapeObject(tokens, m, noun)) return false;
  if (hasAlbumWordInWindow(tokens, m)) return true;
  if (hasAlbumNameNearby(tokens, note, item, m, noun)) return true;
  return hasAlbumLink(tokens, note, item, m);
}

// ── the gate ──

// Why a card's notes cannot ship as they are, or null. It names the first note
// that fails and no other: one send-back carries one correction.
function noteGroundingReason(
  input: Record<string, unknown>,
  lookup: (ref: string) => CitedRecord | null
): string | null {
  const tracks = toTrackList(input.tracks);
  // It never asks for a better number: told to "fix the number", a model guesses
  // a new one.
  const fix = "rewrite the note using only facts your search results showed";
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i];
    const ref = t?.ref;
    if (typeof ref !== "string" || !ref || ref === NO_REF) continue;
    const item = lookup(ref);
    if (!item) continue;
    const note = String(t?.note ?? "");

    // 1. A year against the shown release year. One year off is a reissue, and a
    // year inside the song's or the album's own name is a name ("1979").
    const shownYear = String(item.album?.release_date || "").slice(0, 4);
    if (shownYear && Number.isFinite(Number(shownYear))) {
      for (const y of extractYears(note)) {
        if (Math.abs(Number(y) - Number(shownYear)) <= 1) continue;
        if (String(item.name ?? "").includes(y)) continue;
        if (String(item.album?.name ?? "").includes(y)) continue;
        return `track ${i + 1}'s note says "${y}", but the search result you cited shows ${shownYear} — ${fix}`;
      }
    }

    // 2. A length or a moment against the shown length. Spotify sometimes returns
    // a length of 0, which is no length to check against.
    if (typeof item.duration_ms === "number" && item.duration_ms > 0) {
      const actual = item.duration_ms / 1000;
      const shown = formatClock(item.duration_ms);
      for (const c of durationClaims(note)) {
        const before = wordBefore(note, c.start);
        const after = wordAfter(note, c.end);
        if (
          POSITION_BEFORE.has(before) ||
          POSITION_AFTER.has(after) ||
          (c.kind === "clock" && before === "around")
        ) {
          // Only a moment past the end is wrong. The end is the one the model was
          // shown, rounded to the second: a 6:03.6 song reads "6:04".
          if (c.seconds > Math.round(actual)) {
            return `track ${i + 1}'s note puts a moment at "${c.text}", but the search result you cited shows the track is only ${shown} long — ${fix}`;
          }
        } else if (DIRECTIONAL.has(before)) {
          const ok = before === "over" ? actual > c.seconds : actual < c.seconds;
          if (!ok) {
            return `track ${i + 1}'s note says "${before} ${c.text}", but the search result you cited shows the track's length as ${shown} — ${fix}`;
          }
        } else {
          // "six minutes" is fair rounding for 5:41. A clock is not rounding: the
          // model was shown the exact length, so it only gets five seconds.
          const tolerance = c.kind === "clock" ? 5 : 30;
          if (Math.abs(c.seconds - actual) > tolerance) {
            return `track ${i + 1}'s note calls it "${c.text}", but the search result you cited shows the track's length as ${shown} — ${fix}`;
          }
        }
      }
    }

    // 3. "opens the album" or "closes the album" against the shown position.
    const trackNo = item.track_number ?? 0;
    const totalTracks = item.album?.total_tracks ?? 0;
    if (trackNo > 0 && totalTracks > 0) {
      const isEdition = EDITION_RE.test(String(item.album?.name ?? ""));
      const tokens = tokenize(note);
      for (const { re, wantTrack, what } of [
        { re: OPENER_RE, wantTrack: 1, what: "opens the album" },
        { re: CLOSER_RE, wantTrack: totalTracks, what: "closes the album" },
      ]) {
        if (re === CLOSER_RE && isEdition) continue;
        const m = re.exec(note);
        if (!m || !albumPositionContext(tokens, note, item, m)) continue;
        if (trackNo !== wantTrack) {
          return `track ${i + 1}'s note says it ${what} ("${m[0]}"), but the search result you cited shows it as track ${trackNo} of ${totalTracks} — ${fix}`;
        }
      }
    }

    // 4. "title track" against the shown album. Both names are compared without
    // an edition and without a leading "The": "Vandalist" is the title track of
    // "THE VANDALIST". A single is not an album, even when its name is the song's.
    if (/title track/i.test(note)) {
      const albumName = String(item.album?.name ?? "");
      const bare = (name: string) => normalize(stripSuffixes(name.replace(EDITION_TAIL_RE, ""))).replace(/^the /, "");
      const normAlbum = bare(albumName);
      const normTitle = bare(String(item.name ?? ""));
      if (item.album?.album_type === "single") {
        return `track ${i + 1}'s note calls it a "title track", but the search result you cited shows its release is a single, not an album — ${fix}`;
      }
      if (normAlbum && normTitle && normAlbum !== normTitle) {
        return `track ${i + 1}'s note calls it a "title track", but the search result you cited shows the album as "${albumName}", not "${item.name}" — ${fix}`;
      }
    }
  }
  return null;
}

// The completeness check and the note check as one gate for one run. It is a
// factory because the send-backs are counted per run. A new mixtape and a
// one-song replace use it; a typed refine's notes are not checked.
function makeGroundingGate({
  hard,
  lookup,
}: {
  hard: (input: Record<string, unknown>) => string | null;
  lookup: (ref: string) => CitedRecord | null;
}): (input: Record<string, unknown>, ctx?: { lastTurn?: boolean }) => string | null {
  let bounces = 0;
  return (input, ctx) => {
    // A hollow card never ships, however late the run is.
    const hardGap = hard(input);
    if (hardGap) return hardGap;
    const violation = noteGroundingReason(input, lookup);
    if (!violation) return null;
    // A note can be sent back by mistake, and that must never cost the visitor
    // the card: two send-backs at most, and none when no round is left.
    if (bounces >= 2 || ctx?.lastTurn) {
      console.warn(
        `[curator] grounding gate ${ctx?.lastTurn ? "out of turns" : "exhausted"} — accepting: ${violation}`
      );
      return null;
    }
    bounces++;
    // The evals tell these send-backs from incomplete cards by this prefix.
    return `grounding: ${violation}`;
  };
}

export {
  TRACK_COUNT,
  TRACK_KEYS,
  NO_REF,
  toTrackList,
  extractYears,
  noteGroundingReason,
  makeGroundingGate,
};
