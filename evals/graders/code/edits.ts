// edits: did a refine or a replace change what it had to, and nothing else?
//
// What changed is worked out from the card before and after, not from what the
// run says it changed. Whether a change suits the request is for a person:
// `expect.person` in the case asks, and code only answers for the rest.

import { NO_REF } from "../../../server/curator.ts";
import { sameTrack } from "../../../server/lc/cardDiff.ts";
import { sameSong } from "../../../server/lc/replaceSong.ts";
import { creditsArtist, matchedRecord } from "./constraints.ts";
import type { CardEntry, Finding, Grade, Grader, SavedCard, SavedTrack } from "../types.ts";

const label = (t: SavedTrack | undefined) => (t ? `${t.artist} — ${t.title}` : "");
const text = (line: string | undefined) => (line ?? "").trim();

// Same artist and title, whatever the note says.
const sameName = (a?: SavedTrack, b?: SavedTrack) =>
  Boolean(a && b) && sameTrack({ ...a, note: "" }, { ...b, note: "" });

// Rows that differ, from 0. The server's own rule (cardDiff.ts): the note
// counts, case and outer spaces in the names don't.
function changedRows(before: SavedCard, card: SavedCard): number[] {
  const rows = Math.max(before.tracks.length, card.tracks.length);
  return Array.from({ length: rows }, (_, i) => i).filter((i) => !sameTrack(before.tracks[i], card.tracks[i]));
}

// The replace rule for a repeat: a remaster or a live take is the same song.
// What Spotify matched counts too, because that is what plays.
function isSong(a: SavedTrack, b: SavedTrack): boolean {
  if (a.ref && a.ref !== NO_REF && a.ref === b.ref) return true;
  if (a.spotifyUri && a.spotifyUri === b.spotifyUri) return true;
  const names = (t: SavedTrack) => [t, matchedRecord(t)].filter((named) => named !== null);
  return names(a).some((one) => names(b).some((other) => sameSong(one, other)));
}

const unknown = (detail: string): Grade => ({ status: "unknown", findings: [{ kind: "no-data", detail, text: "" }] });

function grade(entry: CardEntry): Grade | null {
  const action = entry.action ?? entry.case?.action ?? "new";
  if (action === "new") return null;
  const { before, card } = entry;
  if (!before?.tracks.length) return unknown("the card before the edit was not saved");
  if (!entry.case) return unknown("the case was not saved");
  const { expect, position, adjustment } = entry.case;
  if (action === "replace" && position === undefined) return unknown("the case has no position");
  if (action === "refine" && !expect) return unknown("the case does not say what may change");

  const all = before.tracks.map((_, i) => i);
  const remove = expect?.remove ?? (action === "replace" ? [position!] : []);
  const keep = expect?.keep ?? all.filter((i) => !remove.includes(i));
  const wrongRow = [...remove, ...keep, ...(position === undefined ? [] : [position])].find((i) => !before.tracks[i]);
  if (wrongRow !== undefined) return unknown(`the case names row ${wrongRow}, which the card does not have`);

  const changed = changedRows(before, card);
  const titleChanged = text(before.title) !== text(card.title);
  const vibeChanged = text(before.vibe) !== text(card.vibe);
  const findings: Finding[] = [];
  if (card.tracks.length !== before.tracks.length) {
    findings.push({ kind: "count", detail: `${card.tracks.length} songs, was ${before.tracks.length}`, text: "" });
  }
  // gone from the whole card: moving a song down is not removing it
  for (const row of remove) {
    const old = before.tracks[row]!;
    const at = card.tracks.findIndex((t) => isSong(old, t));
    if (at !== -1) findings.push({ kind: "not-removed", track: at + 1, detail: `${label(old)} had to go`, text: label(card.tracks[at]) });
  }
  for (const row of keep) {
    const [old, now] = [before.tracks[row]!, card.tracks[row]];
    if (!sameName(old, now)) {
      findings.push({ kind: "kept-song", track: row + 1, detail: `had to stay ${label(old)}`, text: label(now) });
    } else if (changed.includes(row)) {
      findings.push({ kind: "kept-note", track: row + 1, detail: `the note had to stay: ${old.note ?? ""}`, text: now!.note ?? "" });
    }
  }
  for (const row of changed) {
    const now = card.tracks[row];
    for (const name of expect?.noArtists ?? []) {
      if (now && creditsArtist(now, name)) {
        findings.push({ kind: "banned-artist", track: row + 1, detail: `${name} was ruled out`, text: label(now) });
      }
    }
  }
  if (action === "replace") {
    const now = card.tracks[position!];
    const twin = now ? before.tracks.findIndex((t, i) => i !== position && isSong(t, now)) : -1;
    if (twin !== -1) findings.push({ kind: "repeat", track: position! + 1, detail: `same song as track ${twin + 1}`, text: label(now) });
  }
  // a replace returns one song, so its title and vibe are never its to change
  if (expect?.sameTitle || action === "replace") {
    if (titleChanged) findings.push({ kind: "title", detail: `had to stay ${before.title}`, text: card.title ?? "" });
    if (vibeChanged) findings.push({ kind: "vibe", detail: `had to stay ${before.vibe}`, text: card.vibe ?? "" });
  }
  const untouched = !changed.length && !titleChanged && !vibeChanged && before.accent === card.accent;
  const mayStay = keep.length === all.length && expect?.sameTitle;
  if (untouched && !findings.length && !mayStay) {
    findings.push({ kind: "nothing-changed", detail: "the card is the same as before", text: adjustment ?? "" });
  }

  const failed = findings.length > 0;
  if (!failed && expect?.person) {
    const swaps = changed.map((i) => `${i + 1}. ${label(before.tracks[i])} > ${label(card.tracks[i])}`);
    const asked = adjustment ?? `replace track ${position! + 1}`;
    findings.push({ kind: "person", detail: expect.person, text: [asked, ...swaps].join(" | ") });
  }
  const saved = entry.changed?.toSorted((a, b) => a - b);
  return {
    status: failed ? "fail" : expect?.person ? "flagged" : "pass",
    findings,
    facts: {
      changedTracks: changed.map((i) => i + 1), // from 1, like a finding's `track`
      kept: all.filter((i) => !changed.includes(i)).length,
      titleChanged,
      vibeChanged,
      ...(saved && saved.join() !== changed.join() ? { savedChangedTracks: saved.map((i) => i + 1) } : {}),
    },
  };
}

const edits: Grader = { name: "edits", grade };

export { changedRows, edits };
