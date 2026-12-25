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

import { cardForPress, cardInOrder, shareSetDecision, toShareCard, verifiedUris, SET_GONE, type ShareCard, type ShareTrack } from "./shares.ts";

export const TRUSTED_MAX = 500;
// One level of undo needs two (the card and its parent); three is slack for
// a refine whose title change moved it to another key and back.
export const VERSIONS_PER_CARD = 3;

export function makeTrustedCards(max: number = TRUSTED_MAX, perKey: number = VERSIONS_PER_CARD) {
  // oldest first, in both maps
  const cards = new Map<string, ShareCard[]>();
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
      while (cards.size > max) cards.delete(cards.keys().next().value as string);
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
