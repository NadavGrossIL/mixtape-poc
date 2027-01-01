// What anyone may look at without making anything: the front page's shelf of
// new playlists, one mixtape's share page data, and sharing a jam set.

import { Router } from "express";
import type { AppContext } from "../app.ts";
import { asyncRoute } from "../http/errors.ts";
import { cleanVibe } from "../playlistDescription.ts";
import { PLAYLIST_ID_RE, SET_GONE, SET_ID_RE } from "../shares.ts";
import { sanitizePlaylistName } from "../spotify.ts";
import { parseTrackUris } from "../trackUris.ts";
import { sharedSet } from "../trustedCards.ts";

// The key the curator's own copy of a card is kept under (trustedCards.ts): its
// title and vibe exactly as a save would write them on the public playlist.
export function shelfKey(title: unknown, vibe: unknown): string {
  return `${sanitizePlaylistName(title)}\n${cleanVibe(vibe)}`;
}

// One mixtape for its share page (/m/<id>), or null. Public: the playlist
// already is. The curator's copy of the card when we kept one, else the shelf
// entry (title and vibe, no tracks).
//
// A 23-character id is a jam set shared without saving: there is no playlist,
// so `url` is null — never a Spotify link built from it — and no shelf entry to
// fall back on.
export function sharedMixtape(id: string, { shares, latest }: Pick<AppContext, "shares" | "latest">) {
  if (SET_ID_RE.test(id)) {
    const card = shares.get(id);
    return card ? { ...card, id, url: null } : null;
  }
  if (!PLAYLIST_ID_RE.test(id)) return null;
  const url = `https://open.spotify.com/playlist/${id}`;
  const card = shares.get(id);
  if (card) return { ...card, id, url };
  const entry = latest.list().find((m) => m.id === id);
  return entry ? { title: entry.title, vibe: entry.vibe, accent: "ember", tracks: [], id, url } : null;
}

export function sharedRoutes(ctx: AppContext): Router {
  const { who, sameOriginOnly, metrics, latest, shares, trustedCards } = ctx;
  const { requireOwner } = who;
  const router = Router();

  // "Fresh off the press", so a stranger can hear what comes out before typing.
  // Every entry is already a public playlist on the host profile, and latest.ts
  // keeps only what that playlist shows. Costs no Spotify call.
  router.get("/api/latest", (_req, res) => {
    res.json({ mixtapes: latest.list() });
  });

  router.get("/api/mixtape/:id", (req, res) => {
    const mixtape = sharedMixtape(req.params.id, ctx);
    if (!mixtape) return res.status(404).json({ error: "No such mixtape." });
    res.json({ mixtape });
  });

  // Share a jam set without saving it to Spotify. Body: { title, vibe, uris,
  // card? }, the same inputs as a save, the uris in the order on screen. Only
  // the curator's own copy of the card is ever written (shares.ts); title and
  // vibe are the lookup key and nothing more. No model call and no Spotify
  // call, so nothing is counted against the caps.
  router.post("/api/share", sameOriginOnly, (req, res) => {
    const uris = parseTrackUris(req.body?.uris);
    if (typeof req.body?.title !== "string" || !uris) {
      return res.status(400).json({ error: "Missing title or valid track uris" });
    }
    // `card`, the one on screen, only picks among the curator's versions: after
    // an undone refine that kept the same tracks, the uris alone can't tell the
    // two apart.
    const decision = sharedSet(trustedCards.versions(shelfKey(req.body.title, req.body?.vibe)), uris, req.body?.card);
    if ("error" in decision) return res.status(decision.status).json({ error: decision.error });
    // taken down by the owner: the answer is the one for a set we don't know
    if (shares.isHidden(decision.id)) return res.status(404).json({ error: SET_GONE });
    if (!shares.record(decision.id, decision.card)) {
      metrics.count("errors");
      return res.status(500).json({ error: "The set's page could not be saved. Try again.", code: "share-failed" });
    }
    console.log(`[shares] set shared → ${decision.id}`);
    res.json({ id: decision.id, url: `${req.protocol}://${req.get("host")}/m/${decision.id}` });
  });

  // Owner moderation: take one off the shelf, and its share page down. The
  // playlist itself stays: deleting or privatizing it would revoke it from every
  // library that saved it (.claude/rules/spotify.md).
  router.post("/api/latest/hide", sameOriginOnly, asyncRoute(async (req, res) => {
    if (!(await requireOwner(req, res))) return;
    const id = String(req.body?.id || "");
    const hidden = latest.hide(id);
    shares.remove(id);
    if (hidden) console.log(`[latest] owner hid ${id}`);
    res.json({ hidden, mixtapes: latest.list() });
  }));

  return router;
}
