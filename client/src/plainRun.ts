// The run in a listener's words (2026-11-29). The owner: "the simple user
// doesn't really care about all of the stats — put them in an 'under the
// hood' feature that opens if needed." Three specialists agreed the split
// is human words vs engineer words, so everything the panel says by default
// (level 1) is made here, from real events only, and the chart, the call
// numbers and the milliseconds stay behind "How it was made" (level 2,
// runLog.ts's words).
//
//   liveLine     the wait's one line under the headline: what is happening
//                now ("Looking up “Nick Drake Northern Sky”")
//   lookedUp     the wait's "Searched Spotify for": the queries, nothing else
//   madeLine     the card's one summary line ("Made in 23s from 8 Spotify
//                searches.") — never "all 8 found", which the card prints
//   songOrigin   a hovered song's one line ("Spotify's 6th result for …")
//
// Pure: no React, no DOM, no clock. Hostile input (a stored log, an older
// server) can never print "NaN", "undefined", "null" or "Infinity":
// server/test/plainRun.test.ts feeds it some.

import { CARD_SLOTS, liveStep } from "./generationRun.ts";
import { type RunLog, songNumber, writerOf } from "./runLog.ts";

export type WaitProgress = Parameters<typeof liveStep>[0];

const text = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const quote = (s: string) => `“${s}”`;
const fin = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
// refused before it reached Spotify: never "looked up"
const refused = (s: { outcome?: unknown }) => s.outcome === "budget" || s.outcome === "repeat-cap";
const searchesOf = (run: RunLog | null | undefined) => (Array.isArray(run?.searches) ? run!.searches : []);

// What the curator is doing right now, in one line. Read under the
// headline as a pair, so it never says the headline again: the headline is
// the phase ("Picking the songs"), this is the one thing in it now:
// thinking, or which search it is waiting on.
export function liveLine(p: WaitProgress): string {
  const tracks = Array.isArray(p?.logTracks) ? p.logTracks : [];
  const written = tracks.filter(Boolean).length;
  const total = Math.max(CARD_SLOTS, tracks.length);
  const found = tracks.filter((t) => t && t.resolved === true).length;
  const searches = searchesOf(p?.run);
  const answered = searches.some((s) => s.doneAt !== null && !refused(s) && s.outcome !== "failed" && s.outcome !== "quota");
  const playlistOnly = Boolean(text(p?.submitted?.seed)) && !text(p?.submitted?.prompt);
  const thinking = answered
    ? "Going through what Spotify sent back"
    : playlistOnly
      ? "Thinking about your playlist"
      : "Thinking about your prompt";
  switch (liveStep({ ...p, logTracks: tracks })) {
    case "starting":
      // true, and not the headline again ("Reading your prompt")
      return playlistOnly ? "Sending your playlist" : "Sending your prompt";
    case "seeding": {
      const seed = text(p?.submitted?.seed);
      return seed ? `Going through the songs in ${quote(seed)}` : "Going through the songs in your playlist";
    }
    case "searching": {
      const pending = searches.filter((s) => s.doneAt === null && !s.outcome && text(s.query));
      const last = pending[pending.length - 1];
      // answered, the next call not out yet: what it is doing is reading them
      if (!last) return answered ? thinking : "Looking songs up";
      // no "on Spotify": the 376px line cut "…and 4 more on Sp…" (2026-11-29)
      const more = pending.length - 1;
      return `Looking up ${quote(text(last.query))}${more > 0 ? ` and ${more} more` : ""}`;
    }
    case "thinking":
    case "picking":
      return thinking;
    case "writing":
      return written >= total ? `All ${total} songs written` : `Writing song ${written + 1} of ${total}`;
    case "checking":
      // found among the marks shown so far, never ahead of the sleeve; no
      // "0 of 8 found" before the first song is found, which read as a failure
      return written > 0 && found > 0 ? `${found} of ${written} found on Spotify` : "Checking the songs on Spotify";
    case "checked":
      return found === written ? `All ${written} found on Spotify` : `${found} of ${written} found on Spotify`;
  }
}

// The queries the curator has sent to Spotify, oldest first: the words
// only, each once (a repeat was its own call — level 2 lists it twice). A
// refused search never reached Spotify, and an empty one says nothing.
export function lookedUp(run: RunLog | null | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const s of searchesOf(run)) {
    if (refused(s)) continue;
    const q = text(s.query);
    if (!q) continue;
    const k = q.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(q);
  }
  return out;
}

// "top", "2nd", "3rd", "4th", "11th", "22nd": a result's place, in words
export function ordinal(n: number): string {
  if (n === 1) return "top";
  const teen = n % 100 >= 11 && n % 100 <= 13;
  const suffix = teen ? "th" : n % 10 === 1 ? "st" : n % 10 === 2 ? "nd" : n % 10 === 3 ? "rd" : "th";
  return `${n}${suffix}`;
}

// "23s", "1m 4s", "under a second"
export function plainDuration(ms: unknown): string | null {
  const v = fin(ms);
  if (v === null || v < 0) return null;
  if (v < 1000) return "under a second";
  const s = Math.round(v / 1000);
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m${s % 60 ? ` ${s % 60}s` : ""}`;
}

// searches that reached Spotify (cached answers are still its results)
function spotifySearches(log: RunLog): number {
  const listed = searchesOf(log);
  const count = Math.max(fin(log.searchCount) ?? 0, listed.length);
  return Math.max(0, Math.round(count) - listed.filter(refused).length);
}

// The card's one line about how its take was made. `numbered`: more than
// one take exists, so it says which ("Take 2 made in 12s…"). null for a
// take still running or not a finished make/refine.
export function madeLine(log: RunLog | null | undefined, opts: { numbered: boolean }): string | null {
  if (!log || log.status !== "done") return null;
  const take = fin(log.take);
  const head = opts.numbered && take !== null && Number.isInteger(take) && take >= 1 ? `Take ${take} made` : "Made";
  const time = plainDuration(log.totalMs);
  const n = spotifySearches(log);
  // the reused ones counted, when any (panel round 5): the step list marks
  // each with its chip, and the line agrees with them
  const reused = Array.isArray(log.searches) ? log.searches.filter((s) => s && s.cached === true && s.doneAt !== null).length : 0;
  const from =
    n === 0
      ? " with no Spotify searches"
      : ` from ${plural(n, "Spotify search", "Spotify searches")}${reused > 0 && reused <= n ? ` (${reused} reused)` : ""}`;
  return `${head}${time ? ` in ${time}` : ""}${from}.`;
}

// The sheet's summary for one take, when its tab is picked (2026-11-29,
// the session sheet): the prompt's take is the card's own line ("Made in
// 22s from 8 Spotify searches."); a refine or a replace says what it
// changed, since the tab above it only says "Take 2". null while running.
export function takeSummary(log: RunLog | null | undefined, opts: { undone?: boolean } = {}): string | null {
  if (!log || log.status !== "done") return null;
  const time = plainDuration(log.totalMs);
  const inTime = time ? ` in ${time}` : "";
  const changed = (Array.isArray(log.changed) ? log.changed : []).filter((i) => Number.isInteger(i) && i >= 0 && i < 64);
  const note = text(log.ask);
  const forNote = note ? ` for ${quote(note.length > 40 ? `${note.slice(0, 37).trimEnd()}…` : note)}` : "";
  let line: string | null;
  if (log.kind === "refine") line = changed.length ? `Swapped ${plural(changed.length, "song", "songs")}${forNote}${inTime}.` : `Rewrote the notes${forNote}${inTime}.`;
  else if (log.kind === "replace") line = changed.length ? `Replaced song ${songNumber(changed[0])}${inTime}.` : `Replaced a song${inTime}.`;
  else line = madeLine(log, { numbered: false });
  if (line && opts.undone) line += " Undone.";
  return line;
}

// Where the song keyed `key` came from, in one plain line for the card's
// hover (it shows in the summary line's place, so it is short). `track` is
// the card's own row: its `resolved` is the truth about Spotify. `numbered`:
// several takes, so a song from an older take says which.
export function songOrigin(
  logs: RunLog[] | null | undefined,
  key: string,
  track: { resolved?: boolean } | null | undefined,
  opts: { numbered: boolean; currentTake?: number } = { numbered: false }
): string | null {
  if (!track) return null;
  // "not on Spotify": the card's tag says the same words
  // panel round 4: "Not on Spotify" beside "Spotify's 3rd result" read as a
  // contradiction — say what failed, and no rank on an unconfirmed song
  const unverified = track.resolved === false ? "Couldn't confirm this exact song on Spotify." : null;
  const w = Array.isArray(logs) ? writerOf(logs, key) : null;
  const src = w && Array.isArray(w.log.sources) ? (w.log.sources.find((s) => s?.index === w.index) ?? null) : null;
  let origin: string | null = null;
  if (w && src) {
    if (src.source === "search") {
      const ids = (Array.isArray(src.from) ? [...src.from] : []).sort((a, b) => a - b);
      const first = searchesOf(w.log).find((s) => s.id === ids[0]);
      const q = text(first?.query);
      const hit = first && Array.isArray(src.hits) ? src.hits.find((h) => h?.id === first.id) : undefined;
      const rank = fin(hit?.rank);
      // a song Spotify then couldn't confirm was picked from those results,
      // never found (2026-11-29: the old wording implied a link)
      const lead = unverified ? "Picked from " : "";
      if (q && unverified) origin = `The agent picked it after searching ${quote(q)}`;
      else if (q && rank !== null && rank >= 1 && Number.isInteger(rank)) origin = `${lead}Spotify's ${ordinal(rank)} result for ${quote(q)}`;
      else if (q) origin = `${unverified ? "Picked from" : "Found in"} the results for ${quote(q)}`;
    } else if (w.log.kind !== "make" && (src.source === "earlier" || src.source === "no-ref")) {
      // a refine's new song with no search of its own (panel round 4): the
      // same words as its step's note
      origin = "Picked without a new search";
    } else if (src.source === "earlier") {
      const where = w.log.kind === "make" ? "results it had already looked up" : "results from an earlier take";
      origin = `${unverified ? "Picked from" : "Found in"} ${where}`;
    } else if (src.source === "no-ref") {
      origin = "Picked without a search";
    } else if (src.source === "unmatched") {
      origin =
        track.resolved === false
          ? "The search result it quoted didn't match"
          : "The search result it quoted didn't match — Spotify found the song on its own";
    }
    const take = fin(w.log.take);
    // a song an earlier take put there and this one kept (panel round 4)
    if (origin && opts.numbered && take !== null && opts.currentTake !== undefined && take < opts.currentTake)
      origin = `Kept from take ${take} · ${origin}`;
    else if (origin && opts.numbered && take !== null && take !== opts.currentTake) origin = `Take ${take} · ${origin}`;
  }
  if (unverified) return origin ? `${unverified} ${origin}.` : unverified;
  return origin ? `${origin}.` : null;
}
