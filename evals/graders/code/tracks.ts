// tracks: is every song from a search result the run really saw, and did
// Spotify have it?
//
// Two questions, kept apart because the fixes differ: "not-searched" is the
// curator picking from memory, "not-found" is a song that won't be on the
// playlist. An edit answers only for the rows it changed.

import { NO_REF } from "../../../server/curator.ts";
import { sameTrack } from "../../../server/lc/cardDiff.ts";
import { REQUEST_SEARCH_BUDGET } from "../../../server/sharedRun.ts";
import { MATCH_THRESHOLD, rank } from "../../../server/trackMatch.ts";
import { changedRows } from "./edits.ts";
import type { CardEntry, Evidence, Finding, Grade, Grader, SavedCard, SavedTrack } from "../types.ts";

type Row = { ref?: string; artist: string; title: string };

const label = (t: Row) => `${t.artist} — ${t.title}`;
const hasRef = (t: Row) => Boolean(t.ref) && t.ref !== NO_REF;

// A continued edit also remembers what the card's first conversation found. A
// fresh thread never saw it, whatever was saved beside it.
function rowsSeen(evidence: Evidence): Row[] {
  const earlier = evidence.original && evidence.thread !== "fresh" ? rowsSeen(evidence.original) : [];
  return [...evidence.searches.flatMap((s) => s.rows), ...earlier];
}

// The ref can belong to another row than the song written beside it. Same
// test and threshold as the server's (spotify.ts verifyRef).
function isRecord(row: Row, track: SavedTrack): boolean {
  const item = { name: row.title, artists: row.artist.split(", ").map((name) => ({ name })) };
  return (rank([item], track, "ref").best?.score ?? 0) >= MATCH_THRESHOLD;
}

// Why the song is not from a search, or null when it is.
function searchGap(track: SavedTrack, seen: Row[]): string | null {
  if (!hasRef(track)) return "no ref, so no search result behind it";
  const rows = seen.filter((row) => row.ref === track.ref);
  if (!rows.length) return "its ref is in no search result";
  return rows.some((row) => isRecord(row, track)) ? null : `its ref belongs to ${label(rows[0]!)}`;
}

// The edit kept this song and reworded its note or moved it: the curator was
// handed it with the card, so there was nothing to search for.
function alreadyOn(before: SavedCard | undefined, track: SavedTrack): boolean {
  return Boolean(
    before?.tracks.some((old) =>
      hasRef(old) && hasRef(track)
        ? old.ref === track.ref && isRecord(old, track)
        : sameTrack({ ...old, note: "" }, { ...track, note: "" })
    )
  );
}

const unknown = (detail: string): Grade => ({ status: "unknown", findings: [{ kind: "no-data", detail, text: "" }] });

function grade(entry: CardEntry): Grade | null {
  const { card, before, evidence } = entry;
  if (!card.tracks.length) return unknown("the card has no tracks");
  const isEdit = (entry.action ?? entry.case?.action ?? "new") !== "new";
  const rows = !isEdit ? card.tracks.map((_, i) => i) : before ? changedRows(before, card) : entry.changed;
  if (!rows) return unknown("which rows the edit changed was not saved");
  if (!rows.length) return null; // the edit picked no song; `edits` judges that

  const seen = evidence?.searches ? rowsSeen(evidence) : null;
  const lostSearches = evidence?.thread === "continued" && !evidence.original;
  // With no search left the server gives up without asking Spotify. Which song
  // that hit is not saved, so the words don't say.
  const ranOut = (evidence?.spotifySearches ?? 0) >= REQUEST_SEARCH_BUDGET;
  const notFound = ranOut ? "not found, and the run had used all its searches" : "Spotify could not find it";
  const failed: Finding[] = [];
  const open: Finding[] = [];
  let judged = 0;
  let searched = 0;
  let found = 0;
  let already = 0;
  for (const i of rows) {
    const t = card.tracks[i];
    if (!t) continue; // a row the edit lost; `edits` reports it
    judged++;
    const at = { track: i + 1, text: label(t) };
    if (isEdit && alreadyOn(before, t)) already++;
    else if (seen) {
      const gap = searchGap(t, seen);
      if (!gap) searched++;
      else if (lostSearches && hasRef(t)) open.push({ kind: "not-checked", detail: "the first conversation's searches were not saved", ...at });
      else failed.push({ kind: "not-searched", detail: gap, ...at });
    }
    if (t.resolved === true) found++;
    else if (t.resolved === false) failed.push({ kind: "not-found", detail: notFound, ...at });
    else open.push({ kind: "not-checked", detail: "whether Spotify has it was not saved", ...at });
  }
  if (!judged) return unknown("every row the edit changed is missing");
  return {
    status: failed.length ? "fail" : open.length ? "unknown" : "pass",
    findings: [...failed, ...open],
    facts: {
      judged,
      searched: seen ? searched : null,
      found,
      ...(already ? { alreadyOnCard: already } : {}),
      ...(seen ? {} : { searchHalf: "not graded: no searches were saved" }),
    },
  };
}

const tracks: Grader = { name: "tracks", grade };

export { tracks };
