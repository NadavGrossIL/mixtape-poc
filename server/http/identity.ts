// Who is this browser? A connected Spotify account, or a guest.
//
// Friends log in with their own Spotify accounts (each one added to the app's
// allowlist in Spotify's dashboard, which development mode caps at five). After
// the OAuth callback names the account, a signed cookie remembers it, so a
// login is once per browser. Everyone else is a guest with a signed random id.
// The site's gate answers "may you enter" (gate.ts); this answers "who are you".

import type { Request, Response } from "express";
import type { Config } from "../config.ts";
import { isAnon, newAnonId, SESSION_MAX_AGE_MS, signUser, verifyUser } from "../session.ts";
import * as spotify from "../spotify.ts";
import { readCookie, setCookie } from "./cookies.ts";

const SESSION_COOKIE = "mixtape_user";

export type Identity = ReturnType<typeof makeIdentity>;

export function makeIdentity(config: Pick<Config, "sessionKey" | "deployed">) {
  function callerUser(req: Request): string | null {
    return verifyUser(readCookie(req, SESSION_COOKIE), config.sessionKey);
  }

  // Max-Age tracks the signed window rather than being picked separately: the
  // value carries an issued-at that session.ts stops honouring after
  // SESSION_MAX_AGE_MS, and a cookie outliving that reads as a random logout.
  function remember(req: Request, res: Response, userId: string): void {
    setCookie(req, res, SESSION_COOKIE, signUser(userId, config.sessionKey), SESSION_MAX_AGE_MS / 1000);
  }

  function newGuest(req: Request, res: Response): string {
    const anon = newAnonId();
    remember(req, res, anon);
    return anon;
  }

  // Who is asking, for a route that must have an answer. It may set a cookie,
  // so call it BEFORE any streaming headers go out. A Spotify identity whose
  // token is gone (a redeploy wiped the store) is treated as a guest rather
  // than bounced: the mixtape flow doesn't need their token.
  function callerIdentity(req: Request, res: Response): string {
    const user = callerUser(req);
    return user && (isAnon(user) || spotify.isLoggedIn(user)) ? user : newGuest(req, res);
  }

  // The caller's Spotify user id, or null AFTER sending the 401, so a route can
  // bail with a plain `if (!user) return`.
  function requireSpotifyUser(req: Request, res: Response): string | null {
    const user = callerUser(req);
    if (user && spotify.isLoggedIn(user)) return user;
    res.status(401).json({ error: "Not logged in to Spotify." });
    return null;
  }

  // Is this account the owner's: the one whose refresh token the server holds?
  // Asked without failing: "cannot prove it" is a no.
  async function isOwnerAccount(user: string | null): Promise<boolean> {
    if (!user || isAnon(user)) return false;
    try {
      const ownerId = await spotify.getOwnerId();
      return ownerId !== null && user === ownerId;
    } catch {
      return false;
    }
  }

  // May this request see the owner's pages? Two entry points, because /healthz
  // and the error frames need the answer without a 401 being sent on their
  // behalf: `isOwner` decides and writes nothing, `requireOwner` also refuses.
  async function isOwner(req: Request): Promise<boolean> {
    // A fresh local clone has no owner token and no users to leak, so the door
    // stays open there. Once anything says this process is reachable
    // (config.ts `deployed`), the same condition must fail CLOSED: a missing
    // SPOTIFY_REFRESH_TOKEN (a fresh instance, a rotated secret, a typo) would
    // otherwise publish everyone's prompts to anyone with the URL. Locking the
    // owner out of their own logs is the safe half of that trade.
    if (!spotify.isLoggedIn()) return !config.deployed;
    return isOwnerAccount(callerUser(req));
  }

  async function requireOwner(req: Request, res: Response): Promise<boolean> {
    // owner-only data (prompts, logs, usage) must never sit in a proxy's or the
    // browser's cache, whichever way this goes
    res.setHeader("Cache-Control", "no-store");
    if (await isOwner(req)) return true;
    res.status(401).json({ error: "Owner only." });
    return false;
  }

  return {
    callerUser,
    remember,
    newGuest,
    callerIdentity,
    requireSpotifyUser,
    isOwnerAccount,
    isOwner,
    requireOwner,
  };
}

// The account to read a visitor's playlists with: their own when they have a
// token (private playlists work), else the host's.
export function readerFor(user: string): string {
  return isAnon(user) ? spotify.hostUser() : user;
}

// The name on a visitor's row in the usage list.
export function displayNameOf(user: string): string | null | undefined {
  return isAnon(user) ? "guest" : spotify.getDisplayName(user);
}

// The name in a log line.
export function whoLabel(user: string): string {
  return isAnon(user) ? `guest ${user.slice(5, 11)}` : spotify.getDisplayName(user) || user;
}
