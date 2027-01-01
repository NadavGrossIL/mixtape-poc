// The card on screen, kept for this tab in sessionStorage, so leaving the
// page and coming back doesn't lose it. Pure, no DOM — server/test runs it.
//
// Why: the card lived only in React state. A jam card's links (and a phone's
// in-app browser) can open in the same tab, and Back then reloaded an empty
// page: useUnsavedCardGuard's beforeunload listener keeps Chrome from
// putting the page in its back/forward cache, so nothing came back with it
// (2026-11-23). A reload lost the card the same way (2026-11-22, see
// useUnsavedCardGuard). sessionStorage is per tab and goes when the tab
// closes: Back and reload restore the card, a new tab starts clean.
//
// The playlist pressed from the card rides along (and whether it landed in
// the visitor's library), so a restored card that was already saved doesn't
// offer to save it again and says the same thing it said before.
//
// Storage is user-editable and every URL here becomes an href or an img src,
// so a read keeps only Spotify's own https links (as recent.ts does); the
// server re-checks the card on any refine (server/wire.ts).

import type { MixCard, SearchOutcome, Track, TrackSource } from "./types.ts";
import type { StorageLike as ReadWrite } from "./recent.ts";
import type { LoggedCall, LoggedSearch, RunLog } from "./runLog.ts";
import { creditSources } from "./runLog.ts";
import { SERVER_VERSIONS, takesIdle, trimTakes, type Takes, type Trust } from "./refineRun.ts";

export type StorageLike = ReadWrite & { removeItem(key: string): void };

export const CURRENT_KEY = "mixtape.current.v1";

// `takes` (2026-11-29): the run logs of the takes behind the card, which
// take is on it and which were undone, so a restored card keeps its record
// panel and its "refined: …" line. Beside the card, never on it (runLog.ts).
// Missing or unreadable → no takes, and the panel says the card has no run
// record; an older stored card reads the same way.
//
// `cutAt`: when the card was made, for its CUT stamp. Beside the card for the
// same reason: a refine sends the card itself back to the curator.
export type CurrentCard = {
  card: MixCard;
  cutAt?: number | null;
  playlistUrl: string | null;
  savedToLibrary?: boolean;
  takes?: Takes;
};

function httpsOn(value: unknown, host: string): string | null {
  if (typeof value !== "string") return null;
  try {
    const u = new URL(value);
    return u.protocol === "https:" && u.hostname === host ? value : null;
  } catch {
    return null;
  }
}

const str = (v: unknown): v is string => typeof v === "string";
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function toTrack(value: unknown): Track | null {
  if (!value || typeof value !== "object") return null;
  const t = value as Record<string, unknown>;
  if (!str(t.artist) || !str(t.title) || !str(t.note)) return null;
  const spotifyUrl = httpsOn(t.spotifyUrl, "open.spotify.com");
  const spotifyUri = str(t.spotifyUri) && /^spotify:track:[A-Za-z0-9]+$/.test(t.spotifyUri) ? t.spotifyUri : null;
  const track: Track = {
    artist: t.artist,
    title: t.title,
    note: t.note,
    // a track only counts as resolved with a real Spotify link to press
    resolved: t.resolved === true && Boolean(spotifyUrl && spotifyUri),
    spotifyUrl,
    spotifyUri,
    albumArt: httpsOn(t.albumArt, "i.scdn.co"),
    durationMs: num(t.durationMs),
    year: num(t.year),
  };
  if (str(t.ref)) track.ref = t.ref;
  if (str(t.matchedName)) track.matchedName = t.matchedName;
  return track;
}

// ── the takes' run logs, read back field by field ──
const nums = (v: unknown, max: number): number[] =>
  Array.isArray(v) ? v.filter((x): x is number => typeof x === "number" && Number.isFinite(x)).slice(0, max) : [];
const orNull = (v: unknown): number | null => num(v);
const OUTCOMES: SearchOutcome[] = ["results", "repeat-cap", "budget", "failed", "quota"];
const SOURCES: TrackSource["source"][] = ["search", "earlier", "no-ref", "unmatched"];

function toSearch(v: unknown): LoggedSearch | null {
  if (!v || typeof v !== "object") return null;
  const s = v as Record<string, unknown>;
  const id = num(s.id);
  const at = num(s.at);
  if (id === null || at === null || !str(s.query)) return null;
  return {
    id,
    query: s.query.slice(0, 200),
    at,
    doneAt: orNull(s.doneAt),
    outcome: OUTCOMES.includes(s.outcome as SearchOutcome) ? (s.outcome as SearchOutcome) : null,
    cached: s.cached === true,
    count: orNull(s.count),
    // 2026-11-29 (second pass): the slot wait and the call, when stored
    waitMs: orNull(s.waitMs),
    callMs: orNull(s.callMs),
  };
}

// a model call (runLog.ts LoggedCall), 2026-11-29 second pass
function toCall(v: unknown): LoggedCall | null {
  if (!v || typeof v !== "object") return null;
  const c = v as Record<string, unknown>;
  const n = num(c.n);
  const at = num(c.at);
  if (n === null || at === null) return null;
  const call: LoggedCall = { n, at, doneAt: orNull(c.doneAt) };
  const searches = num(c.searches);
  if (searches !== null) call.searches = searches;
  if (c.committed === true) call.committed = true;
  if (c.failed === true) call.failed = true;
  return call;
}
const CAUSES: NonNullable<RunLog["cause"]>[] = ["quota", "curator-offline", "curator-busy", "deadline", "no-card", "seed-unreadable", "spotify-auth", "failed"];

function toRunLog(v: unknown): RunLog | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  const take = num(r.take);
  if (r.kind !== "make" && r.kind !== "refine" && r.kind !== "replace") return null;
  if (take === null || !str(r.ask)) return null;
  // only a finished take is a record; a running one died with the page
  if (r.status !== "done") return null;
  const m = (r.marks ?? {}) as Record<string, unknown>;
  const list = <T>(x: unknown, f: (y: unknown) => T | null, max: number): T[] =>
    Array.isArray(x) ? x.slice(0, max).map(f).filter((y): y is T => y !== null) : [];
  const writes = list(
    r.writes,
    (w) => {
      const o = w as Record<string, unknown> | null;
      const index = num(o?.index);
      const at = num(o?.at);
      return o && index !== null && at !== null && str(o.artist) && str(o.title)
        ? { index, at, artist: o.artist, title: o.title }
        : null;
    },
    16
  );
  const checks = list(
    r.checks,
    (c) => {
      const o = c as Record<string, unknown> | null;
      const index = num(o?.index);
      const at = num(o?.at);
      return o && index !== null && at !== null ? { index, at, resolved: o.resolved === true } : null;
    },
    16
  );
  const sources = Array.isArray(r.sources)
    ? list(
        r.sources,
        (x) => {
          const o = x as Record<string, unknown> | null;
          const index = num(o?.index);
          if (!o || index === null || !SOURCES.includes(o.source as TrackSource["source"])) return null;
          const src: TrackSource = { index, source: o.source as TrackSource["source"], from: nums(o.from, 64) };
          // a linked song's place in its search's results (second pass)
          const hits = list(
            o.hits,
            (h) => {
              const x = h as Record<string, unknown> | null;
              const id = num(x?.id);
              const rank = num(x?.rank);
              const of = num(x?.of);
              return id !== null && rank !== null && of !== null ? { id, rank, of } : null;
            },
            64
          );
          if (Array.isArray(o.hits)) src.hits = hits;
          return src;
        },
        16
      )
    : null;
  const searches = list(r.searches, toSearch, 64);
  return {
    kind: r.kind,
    take,
    ask: r.ask.slice(0, 500),
    status: "done",
    searches,
    writes,
    checks,
    marks: {
      seedAt: orNull(m.seedAt),
      curateAt: orNull(m.curateAt),
      firstWriteAt: orNull(m.firstWriteAt),
      checkAt: orNull(m.checkAt),
      endAt: orNull(m.endAt),
    },
    totalMs: orNull(r.totalMs),
    // a take stored before one-search-per-song (2026-11-30) is credited the same way
    sources: creditSources(sources, searches, writes),
    rounds: orNull(r.rounds),
    searchCount: Math.max(num(r.searchCount) ?? 0, searches.length),
    changed: nums(r.changed, 16),
    trackKeys: Array.isArray(r.trackKeys) ? r.trackKeys.filter(str).slice(0, 16) : [],
    skew: num(r.skew) ?? 0,
    skewSeen: true,
    calls: list(r.calls, toCall, 16),
    spotify:
      r.spotify && typeof r.spotify === "object"
        ? { searchLiveCallMs: orNull((r.spotify as Record<string, unknown>).searchLiveCallMs) }
        : null,
    cause: CAUSES.includes(r.cause as NonNullable<RunLog["cause"]>) ? (r.cause as RunLog["cause"]) : null,
  };
}

// a stored card, field by field; null when any part of it can't be read
function toCard(v: unknown): MixCard | null {
  if (!v || typeof v !== "object") return null;
  const c = v as Record<string, unknown>;
  if (!str(c.title) || !str(c.vibe) || !str(c.accent) || !Array.isArray(c.tracks)) return null;
  const tracks = c.tracks.map(toTrack);
  if (!tracks.length || tracks.length > 8 || tracks.some((t) => !t)) return null;
  const card: MixCard = { title: c.title, vibe: c.vibe, accent: c.accent, tracks: tracks as Track[] };
  if (str(c.prompt)) card.prompt = c.prompt;
  if (c.seed && typeof c.seed === "object" && str((c.seed as { name?: unknown }).name)) {
    const s = c.seed as { id?: unknown; name: string };
    card.seed = str(s.id) ? { id: s.id, name: s.name } : { name: s.name };
  }
  if (str(c.threadId)) card.threadId = c.threadId;
  if (c.mode === "jam" || c.mode === "mix") card.mode = c.mode;
  return card;
}

// the replay of the server's kept versions (refineRun.ts Trust); unreadable
// → none, and no take offers "Use take N"
function toTrust(v: unknown): Trust {
  if (!v || typeof v !== "object") return { byKey: {}, any: [] };
  const t = v as Record<string, unknown>;
  const byKey: Record<string, number[]> = {};
  if (t.byKey && typeof t.byKey === "object") {
    for (const [k, list] of Object.entries(t.byKey as Record<string, unknown>).slice(-64)) {
      byKey[k] = nums(list, SERVER_VERSIONS);
    }
  }
  return { byKey, any: nums(t.any, SERVER_VERSIONS) };
}

export function parseTakes(v: unknown): Takes {
  if (!v || typeof v !== "object") return takesIdle;
  const t = v as Record<string, unknown>;
  const all = (Array.isArray(t.runs) ? t.runs : []).map(toRunLog).filter((r): r is RunLog => r !== null).slice(-16);
  const current = num(t.current) ?? 1;
  const undone = nums(t.undone, 16);
  // the same rule as a refine's: never the make run, the take on the card or
  // the newest (refineRun.ts trimTakes, 2026-11-29)
  const runs = trimTakes(all, current, undone);
  const parents: Record<number, number> = {};
  if (t.parents && typeof t.parents === "object") {
    for (const [k, p] of Object.entries(t.parents as Record<string, unknown>)) {
      const take = Number(k);
      if (Number.isInteger(take) && typeof p === "number" && Number.isInteger(p)) parents[take] = p;
    }
  }
  const notes: Record<number, string> = {};
  if (t.notes && typeof t.notes === "object") {
    for (const [k, note] of Object.entries(t.notes as Record<string, unknown>)) {
      const take = Number(k);
      if (Number.isInteger(take) && str(note)) notes[take] = note.slice(0, 500);
    }
  }
  // each kept take's card (2026-11-30), so its tab can offer "Use take N"
  // after a reload too; a take whose card can't be read offers nothing
  const cards: Record<number, MixCard> = {};
  if (t.cards && typeof t.cards === "object") {
    for (const r of runs) {
      const c = toCard((t.cards as Record<string, unknown>)[String(r.take)]);
      if (c) cards[r.take] = c;
    }
  }
  return { runs, current, undone, parents, notes, cards, trust: toTrust(t.trust) };
}

export function parseCurrentCard(raw: string | null): CurrentCard | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const { card: c, cutAt, playlistUrl, savedToLibrary, takes } = parsed as {
    card?: Record<string, unknown>;
    cutAt?: unknown;
    playlistUrl?: unknown;
    savedToLibrary?: unknown;
    takes?: unknown;
  };
  const card = toCard(c);
  if (!card) return null;
  const pressed = httpsOn(playlistUrl, "open.spotify.com");
  return {
    card,
    cutAt: num(cutAt),
    playlistUrl: pressed,
    savedToLibrary: Boolean(pressed) && savedToLibrary === true,
    takes: parseTakes(takes),
  };
}

export function loadCurrentCard(getStorage: () => StorageLike): CurrentCard | null {
  try {
    return parseCurrentCard(getStorage().getItem(CURRENT_KEY));
  } catch {
    return null; // blocked storage: start clean, as before
  }
}

// null clears it ("make another one", a new run starting).
export function saveCurrentCard(getStorage: () => StorageLike, current: CurrentCard | null): void {
  try {
    const storage = getStorage();
    if (current) storage.setItem(CURRENT_KEY, JSON.stringify(current));
    else storage.removeItem(CURRENT_KEY);
  } catch {
    // full or blocked storage: the card just won't survive a reload
  }
}
