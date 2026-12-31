// The share page, /m/<playlist id>: the pressed card on Mixtape's own domain,
// so a link sent to a friend shows the title, the vibe, the eight tracks and
// their liner notes, with OPEN IN SPOTIFY and "make your own" — and its own
// link preview — instead of a bare Spotify URL.
//
// The one rule: every word on that page is a word this server's curator
// wrote. /api/playlist reads title, vibe and uris from the request body, and
// /api/adjust/stream takes the whole card from the browser, so a card a
// client sends is the sender's word. Hosting it at mixtape's own URL, with a
// preview card in WhatsApp, would be a free defacement/phishing page. So:
//
//   - the generate route records the card it just curated (makeTrustedCards,
//     trustedCards.ts — which keeps the last few versions of each card, so
//     a browser that undoes a refine is still holding a trusted one),
//   - the adjust route records the result built from the TRUSTED parent plus
//     what the curator wrote this turn — never from the card the browser sent
//     back,
//   - the press looks the card up by title+vibe (the shelf's key) and keeps
//     it only when its verified tracks are the uris being pressed, listed in
//     the pressed order (pressedCard, trustedCards.ts), so the page lists
//     what is actually in the playlist.
//
// Anything that misses — a hand-written press, a card older than the last
// TRUSTED_MAX — just gets no page of its own; the shelf entry (title + vibe +
// Spotify link) is the fallback, and past that a 404.
//
// Never the prompt, the seed playlist, the thread id or who pressed it: the
// same line latest.ts and playlistDescription.ts draw. Only fields the public
// playlist or the card itself shows.
//
// Stored one file per playlist under <dir>/shares/, so a press writes one
// small file and a page view reads one; the id is checked against Spotify's
// 22-char shape before it is ever a path. Same DATA_DIR story as metrics.ts.
//
// A jam set (card.mode "jam") can also be shared WITHOUT a Spotify save
// (POST /api/share): same rule — only the curator's own card, only when its
// verified tracks are exactly the ones on screen (shareSetDecision) — under a
// 23-char id derived from the card itself (setShareId). 23, so it can never
// be a playlist id, and the page never builds a Spotify playlist link from
// it; derived, so sharing one set twice writes one file, not two.

import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { errorMessage } from "./errors.ts";
import { readJson, writeJson } from "./jsonFile.ts";

export type ShareTrack = {
  artist: string;
  title: string;
  note: string;
  resolved: boolean;
  spotifyUri: string | null;
  spotifyUrl: string | null;
  albumArt: string | null;
  durationMs: number | null;
  year: number | null;
};

export type ShareCard = {
  title: string;
  vibe: string;
  accent: string;
  tracks: ShareTrack[];
  // only ever "jam", and absent on a mixtape, so a mix share file is
  // byte-for-byte what it was before jam sets existed
  mode?: "jam";
};

export const PLAYLIST_ID_RE = /^[A-Za-z0-9]{22}$/;
// a set shared without a Spotify save (setShareId); one longer than a
// playlist id, so the two shapes never overlap
export const SET_ID_RE = /^[A-Za-z0-9]{23}$/;
const SHARE_ID_RE = /^[A-Za-z0-9]{22,23}$/;
const SPOTIFY_URL_RE = /^https:\/\/open\.spotify\.com\//;
const ART_RE = /^https:\/\/[a-z0-9-]+\.scdn\.co\//;
const TRACK_URI_RE = /^spotify:track:[A-Za-z0-9]{22}$/;
const ACCENT_RE = /^[a-z]{1,20}$/;
const MAX_TRACKS = 20;

function str(v: unknown, max: number): string {
  return typeof v === "string" ? v.slice(0, max) : "";
}
function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
function match(v: unknown, re: RegExp): string | null {
  return typeof v === "string" && re.test(v) ? v : null;
}

function toTrack(value: unknown): ShareTrack | null {
  if (!value || typeof value !== "object") return null;
  const t = value as Record<string, unknown>;
  const artist = str(t.artist, 200);
  const title = str(t.title, 200);
  if (!artist.trim() || !title.trim()) return null;
  return {
    artist,
    title,
    note: str(t.note, 600),
    resolved: t.resolved === true,
    spotifyUri: match(t.spotifyUri, TRACK_URI_RE),
    // these two land in an <a href> and an <img src>
    spotifyUrl: match(t.spotifyUrl, SPOTIFY_URL_RE),
    albumArt: match(t.albumArt, ART_RE),
    durationMs: num(t.durationMs),
    year: num(t.year),
  };
}

// Pure: the card stripped to what the page shows. null when it is not a card
// (a hand-edited file, a half-written one) — never a bad href or a crash.
export function toShareCard(value: unknown): ShareCard | null {
  if (!value || typeof value !== "object") return null;
  const c = value as Record<string, unknown>;
  const title = str(c.title, 100);
  if (!title.trim() || !Array.isArray(c.tracks)) return null;
  const tracks: ShareTrack[] = [];
  for (const t of c.tracks.slice(0, MAX_TRACKS)) {
    const s = toTrack(t);
    if (!s) return null; // a track we can't read is a card we can't vouch for
    tracks.push(s);
  }
  if (!tracks.length) return null;
  return {
    title,
    vibe: str(c.vibe, 200),
    accent: match(c.accent, ACCENT_RE) ?? "ember",
    tracks,
    ...(c.mode === "jam" ? { mode: "jam" as const } : {}),
  };
}

// A refine's result, built from the trusted parent. Only what the curator
// wrote this turn is new: the tracks at the `changed` positions of `merged`,
// and a title, vibe or accent in `said`. `merged` started as the browser's
// card, so nothing else is read from it. null when there is no trusted parent
// or the shapes don't line up.
export function adjustedShareCard(
  parent: ShareCard | undefined,
  merged: unknown,
  changed: ReadonlySet<number>,
  said: Partial<Pick<ShareCard, "title" | "vibe" | "accent">> = {},
): ShareCard | null {
  if (!parent) return null;
  const next = toShareCard(merged);
  if (!next || next.tracks.length !== parent.tracks.length) return null;
  // An unchanged row is the parent's track that looks the same as the row on
  // screen, not the one at that position: the visitor may have dragged songs,
  // and copying by position would then lose one and double another. Each
  // parent track is used once; a row with no match takes the parent's track at
  // its position.
  const face = (t: ShareTrack) => JSON.stringify([t.artist, t.title, t.note, t.spotifyUri]);
  const left = [...parent.tracks];
  const tracks = next.tracks.map((t, i) => {
    if (changed.has(i)) return t;
    const at = left.findIndex((p) => face(p) === face(t));
    return at < 0 ? parent.tracks[i] : left.splice(at, 1)[0];
  });
  const { title = parent.title, vibe = parent.vibe, accent = parent.accent } = said;
  return toShareCard({ ...parent, title, vibe, accent, tracks });
}

// The card with only its verified tracks, when those are exactly the uris, in
// the card's own order. A reordered card is cardInOrder's, below.
export function cardForPress(card: ShareCard | undefined, uris: readonly string[]): ShareCard | null {
  if (!card) return null;
  const verified = card.tracks.filter((t) => t.resolved && t.spotifyUri);
  if (verified.length !== uris.length) return null;
  if (verified.some((t, i) => t.spotifyUri !== uris[i])) return null;
  return { ...card, tracks: verified };
}

// A set's share id: base62 of the sha256 of its share card, first 23 chars.
// Deterministic, so one card is one file however often it is shared.
const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
export function setShareId(card: ShareCard): string {
  let n = BigInt("0x" + crypto.createHash("sha256").update(JSON.stringify(card)).digest("hex"));
  let out = "";
  while (n > 0n) {
    out = BASE62[Number(n % 62n)]! + out;
    n /= 62n;
  }
  // 2^256 is 43 base62 digits; a small hash is zero-padded, never short
  return out.padStart(43, "0").slice(0, 23);
}

// POST /api/share's decision (routes/shared.ts): the curator's own copy of this card,
// its verified tracks exactly the uris on screen, and a jam set — a mixtape
// keeps save-then-share. The body's title and vibe are only the lookup key;
// the page shows the trusted card, never them.
export const SET_GONE = "This set can't be shared — make it again.";
export function shareSetDecision(
  trusted: ShareCard | undefined,
  uris: readonly string[],
): { card: ShareCard; id: string } | { status: 400 | 404; error: string } {
  // The original order is the id: one file per set, however it is reshuffled.
  const canonical = trusted ? cardForPress(trusted, verifiedUris(trusted)) : null;
  const card = cardInOrder(trusted, uris);
  if (!card || !canonical) return { status: 404, error: SET_GONE };
  if (card.mode !== "jam") return { status: 400, error: "Only a jam set can be shared without saving it." };
  return { card, id: setShareId(canonical) };
}

export const verifiedUris = (card: ShareCard) =>
  card.tracks.filter((t) => t.resolved && t.spotifyUri).map((t) => t.spotifyUri as string);

// The card's verified tracks in the order the visitor has them on screen.
// Songs can be dragged (⋮⋮), so a save and a share both accept any order of
// the SAME verified tracks — still only the curator's words, just in the
// visitor's order. A uri that isn't on the card, one missing, or one twice
// gets nothing.
export function cardInOrder(card: ShareCard | undefined, uris: readonly string[]): ShareCard | null {
  if (!card) return null;
  const byUri = new Map(card.tracks.filter((t) => t.resolved && t.spotifyUri).map((t) => [t.spotifyUri as string, t]));
  if (byUri.size !== uris.length || new Set(uris).size !== uris.length) return null;
  const tracks: ShareTrack[] = [];
  for (const u of uris) {
    const t = byUri.get(u);
    if (!t) return null;
    tracks.push(t);
  }
  return { ...card, tracks };
}

// The curator's cards by the shelf key, a few versions each so an undone
// refine is still recognised: trustedCards.ts.

export function makeShares({ dir }: { dir: string }) {
  const folder = path.join(dir, "shares");
  const fileFor = (id: string) => path.join(folder, `${id}.json`);
  // The ids the owner took down. A jam set's id comes from its songs, so
  // without this list anyone still holding the set could share it back.
  const hiddenFile = path.join(folder, "hidden.json");
  const known = readJson(hiddenFile);
  const hidden = new Set<string>(Array.isArray(known) ? known : []);
  let warned = false;

  function write(file: string, value: unknown): void {
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeJson(file, value);
  }

  // true when the page was written
  function record(id: string, card: ShareCard): boolean {
    if (!SHARE_ID_RE.test(id) || hidden.has(id)) return false;
    try {
      write(fileFor(id), card);
      return true;
    } catch (err) {
      if (!warned) {
        warned = true;
        console.warn(`[shares] can't write ${folder}: ${errorMessage(err)} — no new share pages`);
      }
      return false;
    }
  }

  function get(id: string): ShareCard | null {
    if (!SHARE_ID_RE.test(id) || hidden.has(id)) return null;
    // not readJson: this runs on every visit, and one read that fails must not
    // move the page aside
    try {
      return toShareCard(JSON.parse(fs.readFileSync(fileFor(id), "utf8")));
    } catch {
      return null;
    }
  }

  // Takes the page down for good. The page's file goes first, because a full
  // disk still deletes. Throws when the list can't be saved: after a restart the
  // same set could be shared again, so the owner must know.
  function remove(id: string): void {
    if (!SHARE_ID_RE.test(id)) return;
    hidden.add(id);
    fs.rmSync(fileFor(id), { force: true });
    write(hiddenFile, [...hidden]);
  }

  return { record, get, remove, isHidden: (id: string) => hidden.has(id) };
}

// ── the link preview ─────────────────────────────────────────

// Crawlers (WhatsApp, LinkedIn, Slack, X) don't run JS, so /m/<id> is served
// index.html with its title and preview tags rewritten for this mixtape. The
// image stays the site's og.png: a per-mixtape image is a renderer we don't
// have.
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function shareMeta(m: { title: string; vibe: string; tracks?: { artist: string }[]; mode?: string }): {
  title: string;
  description: string;
} {
  const artists = [...new Set((m.tracks ?? []).map((t) => t.artist))];
  const named = artists.slice(0, 3).join(", ") + (artists.length > 3 ? " and more" : "");
  const lead = m.vibe ? `“${m.vibe}”` : "A mixtape";
  // a quoted vibe already ends a sentence ("…English.”), so no period after it
  const withArtists = named ? ` — ${named}.` : m.vibe ? "" : ".";
  return {
    title: `${m.title} — a Mixtape`,
    description:
      m.mode === "jam"
        ? `${lead}${withArtists} A jam set — chords and lyrics for every song, or make your own.`
        : `${lead}${withArtists} Listen on Spotify, or make your own.`,
  };
}

// Swaps the content of the tags index.html already has. A tag that isn't
// there is left alone rather than added: index.html is the one list of them.
export function withShareMeta(
  html: string,
  meta: { title: string; description: string },
  url: string,
): string {
  const t = escapeHtml(meta.title);
  const d = escapeHtml(meta.description);
  const u = escapeHtml(url);
  // a function, not a string: `$&` and `$'` mean something in a replacement
  // string, and a title may hold a dollar sign
  const set = (h: string, re: RegExp, value: string) => h.replace(re, (_m, pre, post) => `${pre}${value}${post}`);
  let out = set(html, /(<title>)[^<]*(<\/title>)/, t);
  out = set(out, /(<meta name="description" content=")[^"]*(")/, d);
  out = set(out, /(<meta property="og:title" content=")[^"]*(")/, t);
  out = set(out, /(<meta property="og:description" content=")[^"]*(")/, d);
  out = set(out, /(<meta property="og:url" content=")[^"]*(")/, u);
  out = set(out, /(<meta name="twitter:title" content=")[^"]*(")/, t);
  out = set(out, /(<meta name="twitter:description" content=")[^"]*(")/, d);
  return out;
}
