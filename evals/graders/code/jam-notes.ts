// jam-notes: do jam notes avoid chords, keys and the rest of the list
// JAM_RULES bans (server/curator.ts)?
//
// It flags; a person confirms. The words have innocent uses — "Keys carry the
// whole room" is the instrument, "easy for two voices" is not a difficulty
// grade — and no pattern can tell, so none is excused here. Too many flags
// costs a minute's reading; a missed one is never seen.

import type { CardEntry, Finding, Grade, Grader } from "../types.ts";

// A bare capital letter is usually just a word ("A gentle start", "B-side"),
// so a chord needs an accidental, a quality or a number after it, or company.
const CHORD = /(?<![\w#♯♭'’-])[A-G](?:[#♯♭b](?:maj|min|m|dim|aug|sus|add)?|maj|min|m|dim|aug|sus|add)?(?:2|4|5|6|7|9|11|13)?(?![\w#♯♭'’-])/g;
const CHORD_LIST = /(?<![\w#♯♭'’-])[A-G](?:(?:\s*[,–-]\s*|\s+(?:to|and|then)\s+|\s*,\s*(?:and|then)\s+)[A-G](?![\w#♯♭'’]))+/g;

// "in G". "A" is also a word, so "in A" needs the end of the phrase or a small
// word after it: "in A, then again" is a key, "in A crowd" is not.
const IN_KEY = /\b[Ii]n (?:[B-G](?![\w'’-]|[ -](?:flat|sharp)\b)|A(?=\s*(?:$|[^\w\s'’-])|\s+(?:and|with|so|but|then|or|to|from|on|at|for|if|when|while|until|all|together|throughout|major|minor)\b))/g;
// "B-flat", "C sharp". With a space, "A flat" is usually a joke or a tyre, so
// it needs "in" before it. "B-flat major" is the key pattern's.
const FLAT_OR_SHARP = /(?<![\w'’-])(?:[B-G][ -]|A-|(?<=\b[Ii]n )A )(?:flat|sharp)\b(?![ -](?:major|minor)\b)/g;

const BANNED: { kind: string; find: RegExp }[] = [
  { kind: "chord", find: /\bchords?\b/gi },
  { kind: "chord", find: CHORD },
  { kind: "chord", find: CHORD_LIST },
  { kind: "key", find: /\bkeys?\b/gi },
  { kind: "key", find: /(?<![\w'’-])[A-G](?:[#♯♭b]|[ -](?:flat|sharp))?[ -](?:major|minor)\b/g },
  { kind: "key", find: IN_KEY },
  { kind: "key", find: FLAT_OR_SHARP },
  { kind: "capo", find: /\bcapo(?:s|ed|ing)?\b/gi },
  { kind: "tuning", find: /\b(?:re|de)?tun(?:ed?\s+(?:up|down)|ed|ings?)\b/gi },
  { kind: "tuning", find: /\b(?:[Dd]rop|[Oo]pen)[ -][A-G]\b/g },
  { kind: "tuning", find: /\bhalf[ -]step\b/gi },
  { kind: "tempo", find: /\b(?:up|down|mid)?-?tempos?\b/gi },
  { kind: "tempo", find: /\bbpm\b|\bbeats per minute\b/gi },
  { kind: "difficulty", find: /\b(?:easy|easier|easiest|easily|difficult(?:y|ies)?|beginners?|intermediate|advanced)\b/gi },
];

function flagNote(note: string): Omit<Finding, "track">[] {
  return BANNED.flatMap(({ kind, find }) =>
    [...note.matchAll(find)]
      .map((m) => m[0])
      .filter((word) => find !== CHORD || word.length > 1)
      .map((detail) => ({ kind, detail, text: note }))
  );
}

function grade({ mode, card }: CardEntry): Grade | null {
  if (mode !== "jam") return null;
  const findings = card.tracks.flatMap((t, i) => flagNote(t.note ?? "").map((f) => ({ ...f, track: i + 1 })));
  return { status: findings.length ? "flagged" : "clear", findings };
}

const jamNotes: Grader = { name: "jam-notes", grade };

export { flagNote, jamNotes };
