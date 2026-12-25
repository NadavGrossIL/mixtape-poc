// limits: are the word limits kept, with 8 different songs?
//
// The curator is only asked to keep these (the prompt and the tool
// descriptions); nothing in the server enforces the word counts.

import { NO_REF } from "../../../server/curator.ts";
import { sameSong } from "../../../server/lc/replaceSong.ts";
import type { CardEntry, Finding, Grade, Grader, SavedTrack } from "../types.ts";

// tests/limits.test.ts fails if the curator's prompt stops saying these.
const LIMITS = { title: 5, vibe: 14, note: 18, songs: 8 };

// A word is a token with a letter or digit in it, in any script, so the lone
// dash in "one voice — and then" is not one.
function countWords(text: unknown): number {
  return String(text ?? "").split(/\s+/).filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
}

function checkLine(kind: "title" | "vibe" | "note", text: string | undefined, track?: number): Finding[] {
  const words = countWords(text);
  const at = track === undefined ? {} : { track };
  if (words === 0) return [{ kind: "blank", ...at, detail: `no ${kind}`, text: text ?? "" }];
  if (words <= LIMITS[kind]) return [];
  return [{ kind, ...at, detail: `${words} words, max ${LIMITS[kind]}`, text: text! }];
}

// The server's own rule for a repeat (a remaster or a live take is the same
// song, a cover is not), plus the same Spotify record under two names.
function isRepeat(a: SavedTrack, b: SavedTrack): boolean {
  const sameRef = Boolean(a.ref) && a.ref !== NO_REF && a.ref === b.ref;
  const sameUri = Boolean(a.spotifyUri) && a.spotifyUri === b.spotifyUri;
  return sameRef || sameUri || sameSong(a, b);
}

function grade({ card }: CardEntry): Grade {
  const { tracks } = card;
  const findings = [
    ...checkLine("title", card.title),
    ...checkLine("vibe", card.vibe),
    ...tracks.flatMap((t, i) => checkLine("note", t.note, i + 1)),
  ];
  if (tracks.length !== LIMITS.songs) {
    findings.push({ kind: "count", detail: `${tracks.length} songs, not ${LIMITS.songs}`, text: "" });
  }
  tracks.forEach((t, i) => {
    const first = tracks.slice(0, i).findIndex((earlier) => isRepeat(earlier, t));
    if (first !== -1) {
      findings.push({ kind: "repeat", track: i + 1, detail: `same song as track ${first + 1}`, text: `${t.artist} — ${t.title}` });
    }
  });
  return { status: findings.length ? "fail" : "pass", findings };
}

const limits: Grader = { name: "limits", grade };

export { LIMITS, countWords, limits };
