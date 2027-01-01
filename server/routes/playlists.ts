// Spotify playlists: the ones a connected visitor can build "in the spirit of",
// and the one a finished card is saved as.

import { Router } from "express";
import type { Request, Response } from "express";
import type { AppContext } from "../app.ts";
import { errorMessage, errorStatus, isQuotaError } from "../errors.ts";
import { playlistLeft, saveFailureCode } from "../failureCode.ts";
import { today } from "../caps.ts";
import { textField } from "../http/body.ts";
import { asyncRoute } from "../http/errors.ts";
import { displayNameOf, whoLabel } from "../http/identity.ts";
import { playMock, sendEvent, startStream } from "../http/sse.ts";
import * as mockRuns from "../mockRuns.ts";
import { cleanVibe, playlistDescription } from "../playlistDescription.ts";
import { isAnon } from "../session.ts";
import * as spotify from "../spotify.ts";
import { parseTrackUris } from "../trackUris.ts";
import { hasCardSongs, pressedCard } from "../trustedCards.ts";
import { shelfKey } from "./shared.ts";

export function playlistRoutes(ctx: AppContext): Router {
  const { who, sameOriginOnly, mock, pressCaps, metrics, usage, latest, shares, trustedCards, inFlight } = ctx;
  const router = Router();

  // The caller's playlists, for the seed picker.
  router.get("/api/playlists", asyncRoute(async (req, res) => {
    const user = who.requireSpotifyUser(req, res);
    if (!user) return;
    try {
      res.json({ playlists: await spotify.listPlaylists(user) });
    } catch (err) {
      console.error("[playlists] failed:", errorMessage(err));
      if (errorStatus(err) === 401) {
        return res.status(401).json({ error: "Not logged in to Spotify." });
      }
      if (errorStatus(err) === 403) {
        // the token predates the playlist-read scopes — one re-login fixes it
        return res.status(403).json({ error: "insufficient_scope" });
      }
      // The 401/403 above are a token the caller can fix by logging in again;
      // this one is the app breaking on them, so it belongs in the funnel.
      metrics.count("errors");
      res.status(500).json({ error: "Your playlists could not be read." });
    }
  }));

  // Put a saved card on the front page's shelf and give it a share page, if it
  // is a card this server's curator wrote. This route reads title, vibe and
  // uris from the body, so without the check a hand-written request could put
  // any text on every visitor's home page (latest.ts, shares.ts).
  function publish(id: string, name: string, uris: string[], body: { title?: unknown; vibe?: unknown; card?: unknown }) {
    const versions = trustedCards.versions(shelfKey(body.title, body.vibe));
    if (hasCardSongs(versions, uris)) {
      latest.record({ id, title: name, vibe: cleanVibe(body.vibe) });
      const shared = pressedCard(versions, uris, body.card);
      // record logs a write that fails; the save has worked all the same
      if (shared) shares.record(id, { ...shared, title: name });
      else console.log(`[shares] ${id} has no page — no curator copy matches these tracks`);
    } else {
      console.log(`[latest] ${id} not listed — not a card this server curated`);
    }
  }

  // Save the card as a real playlist. Every mixtape goes into the HOST account,
  // public, so it is shareable from birth and anyone can keep it with one tap in
  // Spotify — no login, no allowlist (ADR 0002). A caller who IS connected also
  // gets it followed into their own library.
  //
  // Body: { title, uris, vibe?, card? }; `card` only picks which trusted version
  // gets the share page. With Accept: text/event-stream the two real steps
  // (creating → adding) stream as SSE; else plain JSON.
  async function save(req: Request, res: Response) {
    const title = textField(req.body?.title);
    const uris = parseTrackUris(req.body?.uris);
    if (!title || !uris) {
      return res.status(400).json({ error: "Missing title or valid track uris", code: "invalid" });
    }
    const name = spotify.sanitizePlaylistName(title);
    const wantsStream = String(req.headers.accept || "").includes("text/event-stream");
    if (mock) {
      // nothing is created on Spotify; the link's id names no playlist
      const { events, result } = mockRuns.planPress(name, uris.length, `mock${Date.now().toString(36)}`);
      if (wantsStream) return playMock(res, { speed: mock.speed, events, label: "save" });
      console.log("[mock] save — answered");
      return res.json(result);
    }
    const user = who.callerIdentity(req, res);
    const day = today();
    // Checked before anything is created. This is the one paid path that never
    // passed the curator — uncapped, it is an open write to the host's public
    // profile.
    const refusal = pressCaps.refusal(user, String(req.ip), day);
    if (refusal) {
      metrics.count("capped");
      return res.status(429).json({ error: refusal, code: "cap-save" });
    }
    pressCaps.count(user, String(req.ip), day);
    const host = spotify.hostUser();
    if (wantsStream) startStream(res);
    // What a failure leaves behind (failureCode.ts playlistLeft): the last step
    // createPlaylist announced, and the playlist once it has returned one.
    let lastStep: string | null = null;
    let pressed: { id: string; url: string | null } | null = null;
    let saved = false;
    try {
      const { id, url } = (pressed = await spotify.createPlaylist(
        // the card's vibe line, never the prompt (playlistDescription.ts)
        { name, description: playlistDescription(req.body?.vibe), uris, isPublic: true },
        // always listened to, so a failure can say how far it got; sent on only
        // to a streaming caller
        (event, data) => {
          lastStep = event;
          if (wantsStream) sendEvent(res, event, data);
        },
        host
      ));
      if (user === host) {
        saved = true; // it's their own library
      } else if (!isAnon(user)) {
        // A failure here must not fail the save: the playlist exists, and the
        // one-tap way in Spotify still works.
        try {
          await spotify.followPlaylist(id, user);
          saved = true;
        } catch (err) {
          console.warn(`[playlist] follow into ${whoLabel(user)}'s library failed: ${errorMessage(err)}`);
        }
      }
      usage.record(user, displayNameOf(user), "save");
      metrics.count("pressed");
      try {
        publish(id, name, uris, req.body);
      } catch (err) {
        console.warn(`[latest] couldn't record ${id}: ${errorMessage(err)}`);
      }
      console.log(
        `[playlist] (${whoLabel(user)}) pressed ${JSON.stringify(name)} → ${id}` +
          (saved ? " (in their library)" : "")
      );
      const result = { playlistUrl: url, playlistId: id, saved };
      if (!wantsStream) return res.json(result);
      sendEvent(res, "done", result);
      res.end();
    } catch (err) {
      metrics.count("errors");
      console.error("[playlist] failed:", errorMessage(err));
      // detail stays in the server log — clients get a generic line
      const message = isQuotaError(err)
        ? "Spotify's daily limit for this app is used up — try again tomorrow."
        : errorStatus(err) === 401
          ? "The Mixtape account isn't connected on the server."
          : "Saving the playlist failed.";
      // `playlist`: whether this attempt left one on Spotify — "none",
      // "discarded" (made, then deleted as best spotify.ts can) or "exists",
      // with its link. Only "exists" can be in the visitor's own library. Left
      // out when nobody knows.
      const left = playlistLeft(lastStep, pressed !== null, err);
      if (left === "none") pressCaps.giveBack(user, day);
      const facts = {
        code: saveFailureCode(err),
        playlist: left,
        ...(left === "exists" && pressed ? { playlistUrl: pressed.url, playlistId: pressed.id, saved } : {}),
      };
      if (!wantsStream) return res.status(500).json({ error: message, ...facts });
      sendEvent(res, "error", { message, ...facts });
      res.end();
    }
  }
  router.post("/api/playlist", sameOriginOnly, asyncRoute((req, res) => inFlight.until(res, save(req, res))));

  return router;
}
