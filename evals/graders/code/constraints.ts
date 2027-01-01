// constraints: were the plain asks about artists obeyed ("no Drake")?
//
// Only what a case spells out in `constraints` is checked. An artist matches
// as a whole credited name, so "no Drake" finds "Drake, 21 Savage" and
// "X (feat. Drake)" but leaves Nick Drake and Drake Bell alone.

import { normalize } from "../../../server/trackMatch.ts";
import type { CardEntry, Finding, Grade, Grader, SavedTrack } from "../types.ts";

type Named = { artist: string; title: string };

// What separates two names in a credit. Band names hold these too ("Tyler,
// The Creator"), so names are compared as runs of parts, never part by part.
const SEPARATOR = /[,;&+()[\]]|\s(?:and|x|vs\.?|with|feat\.?|ft\.?|featuring)\s/i;

// Guests named in a title. "with" counts only inside brackets: "Dancing with
// Drake" is a song name. Read before normalize, which deletes brackets.
const TITLE_CREDITS = [
  /[([]\s*(?:feat\.?|ft\.?|featuring|with)\s+([^)\]]+)/gi,
  /\s(?:feat\.?|ft\.?|featuring)\s+([^()[\]]+?)(?=\s[-–—]\s|[()[\]]|$)/gi,
];

// Spaces and a leading "The" don't matter ("Jay Z" / "JAY-Z"). A name that is
// all punctuation ("!!!") normalizes to nothing and is compared as written.
function nameParts(credit: string): string[] {
  return credit
    .split(SEPARATOR)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => normalize(part).replace(/^the /, "").replace(/ /g, "") || part.toLowerCase());
}

function holdsRun(parts: string[], wanted: string[]): boolean {
  return wanted.length > 0 && parts.some((_, at) => wanted.every((part, i) => parts[at + i] === part));
}

function credits({ artist, title }: Named, name: string): boolean {
  const guests = TITLE_CREDITS.flatMap((find) => [...title.matchAll(find)].map((m) => m[1]!));
  return [artist, ...guests].some((credit) => holdsRun(nameParts(credit), nameParts(name)));
}

// The record Spotify matched, "Artist, Artist — Title" as resolveTrack writes
// it. It can credit someone the card doesn't, and it is what plays.
function matchedRecord(track: SavedTrack): Named | null {
  const at = track.matchedName?.indexOf(" — ") ?? -1;
  return at === -1 ? null : { artist: track.matchedName!.slice(0, at), title: track.matchedName!.slice(at + 3) };
}

function namesOf(track: SavedTrack): Named[] {
  const record = matchedRecord(track);
  return record ? [track, record] : [track];
}

function creditsArtist(track: SavedTrack, name: string): boolean {
  return namesOf(track).some((named) => credits(named, name));
}

const label = (t: SavedTrack) => `${t.artist} — ${t.title}`;

function grade(entry: CardEntry): Grade | null {
  const rules = entry.case?.constraints;
  const banned = rules?.noArtists ?? [];
  const wanted = rules?.includeArtists ?? [];
  const only = rules?.onlyArtist;
  const max = rules?.maxPerArtist;
  if (!banned.length && !wanted.length && !only && max === undefined) return null;

  const { tracks } = entry.card;
  if (!tracks.length) {
    return { status: "unknown", findings: [{ kind: "no-data", detail: "the card has no tracks", text: "" }], facts: { judged: 0 } };
  }
  const findings: Finding[] = [];
  const unknown: Finding[] = [];
  const leads = new Map<string, number>();
  tracks.forEach((t, i) => {
    const track = i + 1;
    if (!t.artist?.trim()) {
      unknown.push({ kind: "no-artist", track, detail: "no artist to check", text: label(t) });
      return;
    }
    for (const name of banned) {
      if (creditsArtist(t, name)) findings.push({ kind: "banned-artist", track, detail: `${name} was ruled out`, text: label(t) });
    }
    // both the card and the matched record: a tribute act's version is not theirs
    if (only && !namesOf(t).every((named) => credits(named, only))) {
      findings.push({ kind: "other-artist", track, detail: `not by ${only}`, text: label(t) });
    }
  });
  for (const name of wanted) {
    if (!tracks.some((t) => creditsArtist(t, name))) {
      // a nameless row could be the one that was asked for
      const into = unknown.length ? unknown : findings;
      into.push({ kind: "missing-artist", detail: `no song by ${name}`, text: name });
    }
  }
  // Only the first name on a song counts: whether a guest spot breaks "nobody
  // twice" is a matter of opinion. Spotify lists artists with commas.
  if (max !== undefined) {
    tracks.forEach((t, i) => {
      const lead = t.artist?.split(",")[0]?.trim();
      if (!lead) return;
      const key = nameParts(lead).join(" ");
      const songs = (leads.get(key) ?? 0) + 1;
      leads.set(key, songs);
      if (songs > max) findings.push({ kind: "too-many", track: i + 1, detail: `song ${songs} led by ${lead}, max ${max}`, text: label(t) });
    });
  }
  return {
    status: findings.length ? "fail" : unknown.length ? "unknown" : "pass",
    findings: [...findings, ...unknown],
    facts: { judged: tracks.length - unknown.filter((f) => f.kind === "no-artist").length },
  };
}

const constraints: Grader = { name: "constraints", grade };

export { constraints, creditsArtist, matchedRecord };
