// note-truth, the code half: do the years in a note agree with the release
// date Spotify showed? Whether a note is true is for the judge.
//
// The server already refuses a wrong year, and wrong lengths, "opens the
// album" and "title track" claims (noteGroundingReason in server/noteGrounding.ts).
// The year rule is repeated here for the notes that get past it:
//   - a new card or a replace is let through after two refusals, or on the
//     last turn
//   - typed refines skip the check
//   - a track with no search result behind it can't be checked there
//   - cards saved before the check existed (2026-08-23)
// The other three need fields a run doesn't save, so they are not repeated.
//
// "grounded" is not "true": Spotify's date is often a reissue's, and a note
// that repeats it is wrong without inventing anything. That fix is different,
// which is why groundInvented splits the judge's invented notes this way.

import { extractYears } from "../../../server/curator.ts";
import { yearOf } from "./year-fit.ts";
import type { CardEntry, Finding, Grade, Grader, SavedEntry, SavedTrack } from "../types.ts";

//   no-year-in-note   nothing to check here
//   unknown           a year, but no shown date to hold it against
//   grounded          every year is the shown one
//   within-tolerance  off by one somewhere: the server allows it
//   partial           some years are near the shown one, some are not
//   mismatch          none is
type Grounding = "no-year-in-note" | "unknown" | "grounded" | "within-tolerance" | "partial" | "mismatch";

// `names`: the song's and album's names. A year in one of them is a name, not
// a claim ("1979" by Smashing Pumpkins): the server's rule too.
function groundNote(note: unknown, shownReleaseDate: unknown, names: string[] = []): { status: Grounding; noteYears: string[]; shownYear: string | null } {
  const noteYears = extractYears(note).filter((y) => !names.some((name) => name.includes(y)));
  const shown = yearOf(shownReleaseDate);
  const status = ((): Grounding => {
    if (!noteYears.length) return "no-year-in-note";
    if (shown === null) return "unknown";
    const off = noteYears.map((y) => Math.abs(Number(y) - shown));
    if (off.every((d) => d === 0)) return "grounded";
    if (off.every((d) => d <= 1)) return "within-tolerance";
    return off.some((d) => d <= 1) ? "partial" : "mismatch";
  })();
  return { status, noteYears, shownYear: shown === null ? null : String(shown) };
}

// Album names are only in the saved searches, so cards older than those get
// an album called "1989" flagged. A person sees that at once.
function namesFor(track: SavedTrack, entry: SavedEntry): string[] {
  const searches = [...(entry.evidence?.searches ?? []), ...(entry.evidence?.original?.searches ?? [])];
  const albums = searches.flatMap((s) => s.rows).filter((r) => track.ref && r.ref === track.ref).map((r) => r.album);
  return [track.title, track.matchedName, ...albums].filter((name) => typeof name === "string");
}

const groundTrack = (track: SavedTrack, entry: SavedEntry) => groundNote(track.note, track.shownReleaseDate, namesFor(track, entry));

function count(names: string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const name of names) counts[name] = (counts[name] ?? 0) + 1;
  return counts;
}

function grade(entry: CardEntry): Grade {
  const { tracks } = entry.card;
  const notes = tracks.map((t) => groundTrack(t, entry));
  const findings = notes.flatMap(({ status, noteYears, shownYear }, i): Finding[] => {
    if (status !== "mismatch" && status !== "partial" && status !== "unknown") return [];
    const shown = shownYear === null ? "no Spotify date saved" : `Spotify showed ${shownYear}`;
    return [{ kind: status, track: i + 1, detail: `note says ${noteYears.join(" and ")}, ${shown}`, text: tracks[i]!.note ?? "" }];
  });
  const flagged = findings.some((f) => f.kind !== "unknown");
  return {
    status: flagged ? "flagged" : findings.length || !tracks.length ? "unknown" : "clear",
    findings,
    facts: { notes: tracks.length, byStatus: count(notes.map((n) => n.status)) },
  };
}

const noteTruthCode: Grader = { name: "note-truth-code", grade };

// One verdict from a judge. `track` counts from 1.
type JudgedNote = { id: string; trial?: number; track: number; verdict: string };
type GroundedNote = { id: string; trial: number; track: number; status: Grounding | "note-not-found"; noteYears: string[]; shownYear: string | null };

// The notes a judge called invented, split by whether Spotify showed that
// year. A split to read, never a gate, and "grounded" is the most Spotify can
// be blamed for: the invention may be another claim in the same note.
function groundInvented(judgedNotes: JudgedNote[], entries: SavedEntry[]): { rows: GroundedNote[]; counts: Record<string, number> } {
  const rows = judgedNotes
    .filter((j) => j.verdict === "invented")
    .map(({ id, trial = 1, track }): GroundedNote => {
      const entry = entries.find((e) => e.id === id && (e.trial ?? 1) === trial);
      const saved = entry?.card?.tracks[track - 1];
      const grounding = entry && saved ? groundTrack(saved, entry) : { status: "note-not-found" as const, noteYears: [], shownYear: null };
      return { id, trial, track, ...grounding };
    });
  return { rows, counts: count(rows.map((r) => r.status)) };
}

export { groundInvented, groundNote, noteTruthCode };
export type { JudgedNote };
