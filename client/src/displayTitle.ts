// The title a person reads, not the one Spotify files it under (2026-11-29,
// design spec §0.5). Spotify's catalog titles carry release furniture —
// "Cosmic Girl - Remastered 2013", "Idle Moments - Rudy Van Gelder Edition /
// Remastered 1999" — that wrapped under the NEW tag and read as noise. The
// rule strips only what says nothing about the recording (a remaster, an
// edition, mono/stereo, a credit for someone already in the artist line) and
// keeps anything that is information: Live, Acoustic, Radio Edit, Taylor's
// Version, a featured artist who is not credited.
//
// DISPLAY ONLY. Never used for a trackId, an href or URI, the save body, the
// swap instruction a replace sends the server, the copied song list (a paste
// should search exactly what Spotify lists) or a share payload. Jam cards
// keep jamLinks.ts's cleanTitle. Pure; table-tested in
// server/test/displayTitle.test.ts.

const REMASTER = /^(?:\d{4}\s+)?(?:digital(?:ly)?\s+)?remaster(?:ed)?(?:\s+version)?(?:\s+\d{4})?$/i;
const EDITION = /^(?:[\p{L}\d'’.&-]+\s+){0,4}edition$/iu;
const CHANNEL = /^(?:mono|stereo)(?:\s+version)?$/i;
// words that make a suffix information; "version" counts except inside the
// REMASTER / CHANNEL forms above, which are tested first
const KEEP =
  /\b(?:live|acoustic|demo|remix|mix|edit|instrumental|session|take|unplugged|reprise|intro|interlude|outro|part|pt\.?|version|taylor|cover|orchestral|piano|radio|single|extended|original)\b/i;

function partStrippable(part: string): boolean {
  if (!part) return false;
  if (REMASTER.test(part) || CHANNEL.test(part)) return true;
  return EDITION.test(part) && !KEEP.test(part);
}

function suffixStrippable(text: string): boolean {
  const parts = text.split(/[/,]/).map((p) => p.trim());
  return parts.length > 0 && parts.every(partStrippable);
}

// case- and diacritic-folded, punctuation removed, spaces collapsed
function fold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// "feat. Bill Withers" whose every name is already in the artist line
function ownCredit(text: string, artist: string, allowWith: boolean): boolean {
  const m = (allowWith ? /^(?:feat\.?|ft\.?|featuring|with)\s+(.+)$/i : /^(?:feat\.?|ft\.?|featuring)\s+(.+)$/i).exec(text.trim());
  if (!m) return false;
  const names = (m[1] ?? "")
    .split(/,|&|\s+and\s+|\s+x\s+/i)
    .map(fold)
    .filter(Boolean);
  if (!names.length) return false;
  const credited = ` ${fold(artist)} `;
  return names.every((n) => credited.includes(` ${n} `));
}

// One pass: the final bracket group, else the text after the last " - ".
function stripOnce(title: string, artist: string): string | null {
  const bracket = /^(.*\S)\s*[([]([^()[\]]*)[)\]]\s*$/.exec(title);
  if (bracket) {
    const rest = bracket[1] ?? "";
    const inner = bracket[2] ?? "";
    if (suffixStrippable(inner.trim()) || ownCredit(inner, artist, true)) return rest.trim();
  }
  const dash = title.lastIndexOf(" - ");
  if (dash > 0) {
    const rest = title.slice(0, dash).trim();
    const tail = title.slice(dash + 3).trim();
    if (rest && (suffixStrippable(tail) || ownCredit(tail, artist, false))) return rest;
  }
  return null;
}

export function displayTitle(title: string, artist: string): string {
  let out = title;
  for (let pass = 0; pass < 2; pass++) {
    const next = stripOnce(out, artist);
    if (next === null) break;
    out = next;
  }
  return out.trim() ? out : title;
}

// the hover text a cleaned title carries, or undefined when nothing changed
export function listedAs(title: string, artist: string): string | undefined {
  return displayTitle(title, artist) === title ? undefined : `Spotify lists it as: ${title}`;
}
