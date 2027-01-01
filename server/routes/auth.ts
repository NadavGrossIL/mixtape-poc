// Connecting a Spotify account (authorization code flow), and who is signed in.

import { Router } from "express";
import { errorMessage } from "../errors.ts";
import type { AppContext } from "../app.ts";
import { clearCookie, readCookie, setCookie } from "../http/cookies.ts";
import { asyncRoute } from "../http/errors.ts";
import * as spotify from "../spotify.ts";

// carries the OAuth state from /auth/login to /callback
const OAUTH_COOKIE = "mixtape_oauth";
const STATE_TTL_MS = 10 * 60 * 1000;
// Far above the logins a real launch day starts in 10 minutes; ~100 bytes each.
const MAX_PENDING_STATES = 5000;

// States issued by /auth/login and consumed once by /callback.
//
// Expiry alone doesn't bound the map: anyone can hit /auth/login in a loop and
// add thousands of states inside one window until the process runs out of
// memory (and a crash resets the in-memory daily caps). A Map iterates in
// insertion order, so the first key is the oldest login; dropping it only fails
// one abandoned long ago, or one buried under a flood.
function makePendingStates() {
  const issuedAt = new Map<string, number>();
  const dropExpired = () => {
    const cutoff = Date.now() - STATE_TTL_MS;
    for (const [state, at] of issuedAt) if (at < cutoff) issuedAt.delete(state);
  };
  return {
    issue(): string {
      dropExpired();
      while (issuedAt.size >= MAX_PENDING_STATES) {
        const oldest = issuedAt.keys().next().value;
        if (oldest === undefined) break;
        issuedAt.delete(oldest);
      }
      const state = spotify.makeState();
      issuedAt.set(state, Date.now());
      return state;
    },
    has(state: string): boolean {
      dropExpired();
      return issuedAt.has(state);
    },
    use: (state: string) => void issuedAt.delete(state),
  };
}

export function authRoutes({ config, who, gate, metrics, usage }: AppContext): Router {
  const router = Router();
  const states = makePendingStates();

  router.get("/auth/login", (req, res) => {
    if (!spotify.credentialsConfigured()) {
      // A misconfigured server, hit by a real person clicking Connect — the
      // funnel has to show that as breakage, not as nobody trying.
      metrics.count("errors");
      return res
        .status(500)
        .send(
          "Spotify credentials are not configured. Fill in server/.env (see .env.example) and restart the server."
        );
    }
    const state = states.issue();
    // The state also rides a short-lived cookie so /callback can check that it
    // came back on the SAME browser that started the login — otherwise a forged
    // callback link could attach an attacker's Spotify account to a victim's
    // session (login CSRF). SameSite=Lax still sends it on the top-level
    // redirect back from accounts.spotify.com.
    setCookie(req, res, OAUTH_COOKIE, state, STATE_TTL_MS / 1000);
    res.redirect(spotify.authorizeUrl(state));
  });

  router.get("/callback", asyncRoute(async (req, res) => {
    const { code, state, error } = req.query;
    const refuse = (status: number, line: string) => res.status(status).type("text/plain").send(line);
    // Only the browser that started this login may finish it, and only once.
    if (typeof state !== "string" || !states.has(state) || readCookie(req, OAUTH_COOKIE) !== state) {
      return refuse(400, "That sign-in link has expired. Go back to Mixtape and connect again.");
    }
    states.use(state);
    clearCookie(req, res, OAUTH_COOKIE);
    // Cancel on Spotify's page: nothing went wrong, so there is nothing to say.
    if (error === "access_denied") return res.redirect(config.clientUrl);
    try {
      // `error` is the caller's text: it is logged, never shown.
      if (typeof code !== "string") throw new Error(`no code came back (${String(error)})`);
      const { userId, displayName } = await spotify.exchangeCode(code);
      usage.record(userId, displayName, "login");
      who.remember(req, res, userId); // replaces a guest identity, if the browser had one
      console.log(`[auth] ${displayName || userId} connected their Spotify`);
      res.redirect(config.clientUrl);
    } catch (err) {
      metrics.count("errors");
      console.error("[auth] sign-in failed:", errorMessage(err));
      refuse(502, "Spotify did not finish the sign-in. Go back to Mixtape and connect again.");
    }
  }));

  router.get("/auth/status", asyncRoute(async (req, res) => {
    const user = who.callerUser(req);
    const loggedIn = Boolean(user && spotify.isLoggedIn(user));
    res.json({
      loggedIn,
      // lets the client show owner-only surfaces to the right person; the
      // server still enforces it per route. Not only when logged in: a redeploy
      // wipes the saved login, and the owner's cookie is still the owner's.
      owner: await who.isOwnerAccount(user),
      name: loggedIn && user ? spotify.getDisplayName(user) : null,
      // the Mixtape · Jam toggle shows only for a browser that may use it
      jamMode: gate.jamAllowedFor(req),
    });
  }));

  return router;
}
