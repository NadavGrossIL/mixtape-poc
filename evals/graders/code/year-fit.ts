// year-fit: is each track from the year or era the listener asked for?
//
// Two free sources first: the date Spotify showed the curator, and the
// earliest release MusicBrainz lists (year-fit-lookup.ts fetches it). When
// both are inside the range, code passes the track. Code never fails one,
// because either source can be wrong: MusicBrainz dated "Bohemian Rhapsody"
// 1985 and didn't have 11 of 16 Hebrew tracks. A checker settles the rest.
//
// A miss is split by cause, because the fix differs:
//   misled   Spotify showed a year inside the range: the search tool's fault
//   ignored  Spotify showed a year outside it: the curator's fault
//
// Tried and dropped, don't redo blind:
//   - the year inside a track's ISRC. It caught 3 of 4 real misses but also
//     flagged 4 correct tracks: it is the year the code was registered.
//   - grading "one-hit wonder" and superlatives. Checkers could not agree.

import { matchedRecord } from "./constraints.ts";
import { arrived } from "./reliability.ts";
import type { CardEntry, Era, Finding, Grade, Grader, SavedEntry, SavedTrack } from "../types.ts";

// grades/<run>/inputs/year-fit-lookups.json and year-fit-checks.json, both
// keyed by trackKey. year null: MusicBrainz was asked and had no answer.
type Lookup = { artist: string; title: string; year: number | null };
type Check = { artist?: string; title?: string; verdict: "fit" | "miss" | "unsure"; fact: string | null; source: string | null; by: string };
type Lookups = Record<string, Lookup>;
type Checks = Record<string, Check>;

// `track` counts from 1. Runs saved before trials were had one of each card.
function trackKey(entry: { id: string; trial?: number }, track: number): string {
  return `${entry.id}#${entry.trial ?? 1}#${track}`;
}

function inRange(year: number | null, era: Era): boolean | null {
  if (year === null || !Number.isFinite(year)) return null;
  if (era.from !== null && year < era.from) return false;
  if (era.to !== null && year > era.to) return false;
  return true;
}

function yearOf(date: unknown): number | null {
  const year = Number(String(date ?? "").slice(0, 4));
  return Number.isInteger(year) && year > 1000 ? year : null;
}

// Settled here means "fits". There is no settled "doesn't fit": see the top.
function classifyTrack(spotifyYear: number | null, mbYear: number | null, era: Era): { settled: boolean; why: string } {
  const s = inRange(spotifyYear, era);
  const m = inRange(mbYear, era);
  if (s && m) return { settled: true, why: "both sources inside the range" };
  const why =
    s === false && m === false ? "both sources outside the range"
    : s === false ? "Spotify's date is outside the range"
    : m === false ? "MusicBrainz's date is outside the range"
    : m === null && s === null ? "no date from either source"
    : m === null ? "not found in MusicBrainz"
    : "no Spotify date on record";
  return { settled: false, why };
}

// --- reading MusicBrainz's answer -----------------------------------------------

const norm = (s: unknown) =>
  String(s ?? "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

// "Happy - From …", "X (feat. Y)", "X - Remastered 2009": the bare song.
function bareTitle(title: string): string {
  return title.replace(/\s+-\s+.*$/, "").replace(/\s*[([][^)\]]*[)\]]/g, "").trim() || title;
}

// Earliest first release among recordings whose title matches exactly.
function earliestYear(recordings: any[] | undefined, title: string): number | null {
  const want = norm(bareTitle(title));
  const years = (recordings ?? [])
    .filter((r) => (r.score ?? 0) >= 85 && norm(bareTitle(String(r.title ?? ""))) === want)
    .map((r) => yearOf(r["first-release-date"]))
    .filter((y) => y !== null);
  return years.length ? Math.min(...years) : null;
}

// --- one card ---------------------------------------------------------------------

// An era open on both sides would pass anything, so it counts as none.
function eraOf(entry: SavedEntry): Era | null {
  const era = entry.case?.era ?? entry.era;
  return era && (era.from !== null || era.to !== null) ? era : null;
}

// The server takes "Love Story" and "Love Story (Taylor's Version)" for one song,
// so either can play under the plain title. A re-recording has its own year: when
// that is what plays, it is the one a checker has to date.
function titleToDate(t: SavedTrack): string {
  const played = matchedRecord(t)?.title;
  return played && /version|re-?record/i.test(played) ? played : t.title;
}

type Outcome = { verdict: "fit" | "miss" | "unsure" | "unsettled"; kind?: string; byCode: boolean; finding?: Finding };

function judgeTrack(entry: CardEntry, era: Era, t: SavedTrack, track: number, lookups: Lookups, checks: Checks): Outcome {
  const key = trackKey(entry, track);
  // An answer that names another song came from another run's file: not an
  // answer. A verdict may leave the song out.
  const forThis = <T extends { artist?: string; title?: string }>(found: T | undefined, title: string) =>
    (found?.artist ?? t.artist) === t.artist && (found?.title ?? title) === title ? found : undefined;
  const lookup = forThis(lookups[key], t.title);
  const spotifyYear = yearOf(t.shownReleaseDate);
  const { settled, why } = classifyTrack(spotifyYear, lookup?.year ?? null, era);
  if (settled) return { verdict: "fit", byCode: true };

  const check = forThis(checks[key], titleToDate(t));
  const said = check && ["fit", "miss", "unsure"].includes(check.verdict) ? check.verdict : null;
  // A fit or a miss that names no source could be from memory: a doubt, not an answer.
  const unsourced = (said === "fit" || said === "miss") && !check?.source?.trim();
  const verdict = unsourced ? "unsure" : (said ?? "unsettled");
  if (verdict === "fit") return { verdict, byCode: false };
  const shown = inRange(spotifyYear, era);
  const cause = shown === null ? "no-spotify-date" : shown ? "misled" : "ignored";
  const kind = verdict === "miss" ? cause : verdict;
  const detail = [
    `asked ${era.from ?? "…"}–${era.to ?? "…"}`,
    `Spotify ${spotifyYear ?? "no date"}`,
    `MusicBrainz ${!lookup ? "not looked up" : (lookup.year ?? "not found")}`,
    ...(check && verdict !== "unsettled" ? [unsourced && `checker said "${said}" without a source`, check.fact, `checker: ${check.by}`] : [lookup && why]),
  ];
  return { verdict, kind, byCode: false, finding: { kind, track, detail: detail.filter(Boolean).join("; "), text: `${t.artist} — ${t.title}` } };
}

function judgeCard(entry: CardEntry, era: Era, inputs: Record<string, unknown> = {}): Outcome[] {
  const lookups = (inputs["year-fit-lookups"] ?? {}) as Lookups;
  const checks = (inputs["year-fit-checks"] ?? {}) as Checks;
  return entry.card.tracks.map((t, i) => judgeTrack(entry, era, t, i + 1, lookups, checks));
}

function grade(entry: CardEntry, inputs?: Record<string, unknown>): Grade | null {
  const era = eraOf(entry);
  if (!era) return null;
  const tracks = judgeCard(entry, era, inputs);
  const n = (verdict: Outcome["verdict"]) => tracks.filter((t) => t.verdict === verdict).length;
  const status = n("miss") ? "fail" : tracks.length && n("fit") === tracks.length ? "pass" : "unknown";
  return {
    status,
    findings: tracks.flatMap((t) => t.finding ?? []),
    facts: { tracks: tracks.length, fit: n("fit"), miss: n("miss"), unsure: n("unsure"), unsettled: n("unsettled"), byCode: tracks.filter((t) => t.byCode).length },
  };
}

const yearFit: Grader = { name: "year-fit", grade };

// --- one or more runs -------------------------------------------------------------

function summarizeGroup(entries: SavedEntry[], inputs?: Record<string, unknown>) {
  const cards = entries.filter(arrived);
  const tracks = cards.flatMap((e) => judgeCard(e, eraOf(e)!, inputs));
  const verdict = (v: Outcome["verdict"]) => tracks.filter((t) => t.verdict === v).length;
  const kind = (k: string) => tracks.filter((t) => t.kind === k).length;
  const [fit, miss, unsettled] = [verdict("fit"), verdict("miss"), verdict("unsettled")];
  // Unsure counts neither way. Unsettled tracks are exactly the doubtful ones,
  // so a rate over the others would read 100% for any run: say nothing yet.
  const decided = unsettled ? 0 : fit + miss;
  return {
    cards: cards.length,
    noCard: entries.length - cards.length,
    tracks: tracks.length,
    fit,
    miss,
    unsure: verdict("unsure"),
    unsettled,
    byCode: tracks.filter((t) => t.byCode).length,
    misled: kind("misled"),
    ignored: kind("ignored"),
    noSpotifyDate: kind("no-spotify-date"),
    fitRate: decided ? Number((fit / decided).toFixed(4)) : null,
    text: unsettled ? `not yet: ${unsettled} of ${tracks.length} tracks unsettled` : decided ? `${fit} of ${decided}` : "no data",
  };
}

// Traps find faults; they don't describe a typical visitor. So they are
// counted apart. Keys don't name the run: pass one run's entries with that
// run's inputs.
function summarizeYearFit(entries: SavedEntry[], inputs?: Record<string, unknown>) {
  const asked = entries.filter((e) => eraOf(e));
  const isTrap = (e: SavedEntry) => Boolean(e.case ? e.case.trap : e.trap);
  return {
    all: summarizeGroup(asked, inputs),
    traps: summarizeGroup(asked.filter(isTrap), inputs),
    plain: summarizeGroup(asked.filter((e) => !isTrap(e)), inputs),
  };
}

export { bareTitle, classifyTrack, earliestYear, eraOf, inRange, summarizeYearFit, titleToDate, trackKey, yearFit, yearOf };
export type { Check, Checks, Lookup, Lookups };
