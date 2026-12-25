// The curator's own copy of each card, by the shelf key (title + vibe as
// pressed), for the share page's one rule (shares.ts): only words this
// server's curator wrote are ever shown.
//
// Why versions, not one card per key (2026-11-29). A refine usually keeps
// the title and vibe, so its result lands on the SAME key. With one slot it
// overwrote the card the browser had before — and the client's undo puts
// exactly that card back on screen. From then on the server's copy and the
// screen disagreed: a jam share 404'd ("make it again"), a saved playlist got
// no share page, and a further refine built its trusted copy from the undone
// card's tracks, so that one missed too. So each key keeps its last few
// versions, and every lookup picks the one the browser is actually holding:
//
//   - adjust: the version whose content is the card sent (parentFor), so the
//     next copy is built from what is on screen; the newest when none is,
//     which is what one slot always did;
//   - press and share: the first version their uris fit (pressedCard,
//     sharedSet), the one matching the optional `card` in the body tried
//     first — two versions can carry the same uris when a refine only
//     rewrote notes or the accent, and only the card tells them apart.
//
// The browser's card only ever SELECTS among copies the curator wrote; no
// word of it is stored or shown. An undo costs nothing: no route, no model
// call, no Spotify call, nothing counted.
//
// The undo trap: keeping "the newest N" is not enough. v1 → v2, undo to v1,
// refine v1 → v3 — if v2 and v3 were the two kept, undoing v3 would fail.
// So add() moves the parent a version was built from to just behind it.
//
// Bounded: TRUSTED_MAX keys (oldest key evicted; 500 is days of traffic
// at the app's caps), VERSIONS_PER_CARD versions each — a few KB per version.
//
// Kept on disk too, when given a `dir` (2026-12-25). Every merge to main
// restarts the server, and in memory alone a card made before the restart and
// saved after it was a stranger's card: no shelf spot, a dead share page. One
// file per key under <dir>/cards/, so a card writes one small file, read back
// once at start. Same DATA_DIR story as metrics.ts. A file holds what a share
// page shows (toShareCard), never the prompt, the thread or whose it is, and
// goes when its key is evicted. The disk is the server's own, but what is read
// back is still parsed like any outside value.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { errorMessage } from "./errors.ts";
import { cardForPress, cardInOrder, shareSetDecision, toShareCard, verifiedUris, SET_GONE, type ShareCard, type ShareTrack } from "./shares.ts";

export const TRUSTED_MAX = 500;
// One level of undo needs two (the card and its parent); three is slack for
// a refine whose title change moved it to another key and back.
export const VERSIONS_PER_CARD = 3;

// The key is a title and a vibe, so it is hashed before it is a path.
const fileName = (key: string) => `${crypto.createHash("sha256").update(key).digest("hex")}.json`;

// One file's key and versions; null when it isn't a card file under its own
// name (half-written, hand-edited, renamed).
function readCards(folder: string, name: string): { key: string; list: ShareCard[] } | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(folder, name), "utf8"));
    if (typeof raw?.key !== "string" || fileName(raw.key) !== name || !Array.isArray(raw.versions)) return null;
    const list = raw.versions.map(toShareCard).filter((c: ShareCard | null) => c !== null);
    return list.length ? { key: raw.key, list } : null;
  } catch {
    return null;
  }
}

// `dir` unset: in memory only.
export function makeTrustedCards(max: number = TRUSTED_MAX, perKey: number = VERSIONS_PER_CARD, dir?: string) {
  // oldest first, in both maps
  const cards = new Map<string, ShareCard[]>();
  const folder = dir === undefined ? null : path.join(dir, "cards");
  let warned = false;

  // A disk that fails must not fail the run that made the card.
  function onDisk(work: (folder: string) => void): void {
    if (!folder) return;
    try {
      work(folder);
    } catch (err) {
      if (warned) return;
      warned = true;
      console.warn(`[cards] can't use ${folder}: ${errorMessage(err)} — cards won't survive a restart`);
    }
  }

  function evict(): void {
    while (cards.size > max) {
      const oldest = cards.keys().next().value as string;
      cards.delete(oldest);
      onDisk((f) => fs.rmSync(path.join(f, fileName(oldest)), { force: true }));
    }
  }

  onDisk((f) => {
    fs.mkdirSync(f, { recursive: true, mode: 0o700 });
    const found = fs
      .readdirSync(f)
      .filter((name) => name.endsWith(".json"))
      .map((name) => ({ name, at: fs.statSync(path.join(f, name)).mtimeMs }))
      .sort((a, b) => a.at - b.at);
    for (const { name } of found) {
      const read = readCards(f, name);
      if (read) cards.set(read.key, read.list.slice(-perKey));
    }
  });
  evict();

  return {
    // `parent`: the stored version this one was refined from, when it is on
    // the same key — kept, and moved up to sit just behind its child.
    add(key: string, card: ShareCard | null, parent?: ShareCard): void {
      if (!card) return;
      const old = cards.get(key) ?? [];
      const up = parent && old.includes(parent) && !sameVersion(parent, card) ? [parent] : [];
      const kept = old.filter((v) => !sameVersion(v, card) && !up.includes(v));
      const list = [...kept, ...up, card].slice(-perKey);
      cards.delete(key); // re-adding moves the key to the newest end
      cards.set(key, list);
      onDisk((f) => {
        const file = path.join(f, fileName(key));
        fs.writeFileSync(`${file}.tmp`, JSON.stringify({ key, versions: list }), { mode: 0o600 });
        fs.renameSync(`${file}.tmp`, file);
      });
      evict();
    },
    // the newest version
    get: (key: string): ShareCard | undefined => cards.get(key)?.at(-1),
    // newest first
    versions: (key: string): readonly ShareCard[] => [...(cards.get(key) ?? [])].reverse(),
  };
}

const sameVersion = (a: ShareCard, b: ShareCard) => JSON.stringify(a) === JSON.stringify(b);

// What the screen shows of a track, for matching only.
const face = (t: ShareTrack) => JSON.stringify([t.artist, t.title, t.note, t.spotifyUri]);

// Pure: the stored version whose content is the card the browser sent — in
// the same order first, then in any order (a jam set invites a reshuffle).
// Title and vibe are already the key; the accent is compared, the mode never
// (it is the stored version's, not the browser's).
export function matchingVersion(versions: readonly ShareCard[], sent: unknown): ShareCard | undefined {
  const s = toShareCard(sent);
  if (!s) return undefined;
  const ordered = s.tracks.map(face);
  const sorted = [...ordered].sort().join("\n");
  const fits = (v: ShareCard) => v.accent === s.accent && v.tracks.length === s.tracks.length;
  return (
    versions.find((v) => fits(v) && v.tracks.map(face).join("\n") === ordered.join("\n")) ??
    versions.find((v) => fits(v) && v.tracks.map(face).sort().join("\n") === sorted)
  );
}

// The trusted parent a refine's copy is built from (adjustedShareCard).
export function parentFor(versions: readonly ShareCard[], sent: unknown): ShareCard | undefined {
  return matchingVersion(versions, sent) ?? versions[0];
}

// The version the browser says it holds first, then the rest newest first.
function candidates(versions: readonly ShareCard[], sent: unknown): ShareCard[] {
  const mine = sent === undefined ? undefined : matchingVersion(versions, sent);
  return mine ? [mine, ...versions.filter((v) => v !== mine)] : [...versions];
}

// POST /api/playlist's share page: the first version whose verified tracks
// are the pressed uris, listed in the pressed order. Any order counts, as on
// the shelf (hasCardSongs): a visitor who dragged a song before saving used to
// get a page with a title and no songs (seen live 2026-12-25).
export function pressedCard(versions: readonly ShareCard[], uris: readonly string[], sent?: unknown): ShareCard | null {
  for (const v of candidates(versions, sent)) {
    const card = cardForPress(v, uris) ?? cardInOrder(v, uris);
    if (card) return card;
  }
  return null;
}

// The shelf's rule (latest.ts): is this save one of the curator's cards — the
// same verified songs, each as many times, in any order? Dragging songs
// around is a feature, not another card.
export function hasCardSongs(versions: readonly ShareCard[], uris: readonly string[]): boolean {
  const songs = (list: readonly string[]) => [...list].sort().join("\n");
  return versions.some((v) => songs(verifiedUris(v)) === songs(uris));
}

// POST /api/share's decision: the first version the uris fit; a 400 (a mix
// card) is an answer too, only a 404 moves on to the next version.
export function sharedSet(
  versions: readonly ShareCard[],
  uris: readonly string[],
  sent?: unknown,
): ReturnType<typeof shareSetDecision> {
  for (const v of candidates(versions, sent)) {
    const decision = shareSetDecision(v, uris);
    if (!("error" in decision) || decision.status !== 404) return decision;
  }
  return { status: 404, error: SET_GONE };
}
