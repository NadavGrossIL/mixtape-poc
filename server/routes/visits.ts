// The two routes that answer about the app rather than for a visitor: the
// page-view beacon and the uptime monitor's health check.

import { Router } from "express";
import type { AppContext } from "../app.ts";
import * as curator from "../curator.ts";
import { healthBody, publicHealthBody } from "../health.ts";
import { asyncRoute } from "../http/errors.ts";
import * as spotify from "../spotify.ts";

export function visitRoutes({ config, who, sameOriginOnly, metrics, outages }: AppContext): Router {
  const router = Router();

  // The client pings this once per load. Counting page requests instead would
  // count crawlers, link-preview fetchers and prefetches as people; a beacon
  // from a browser that actually ran the app is the honest number. Nothing
  // per-person is recorded: just the tick, and whether this browser had been
  // here before. The owner reloading their own page is not an audience, so
  // those are left out — unless the owner can't be resolved, because one view
  // too many is a rounding error and a silently dropped visitor is a broken
  // funnel.
  router.post("/api/view", sameOriginOnly, asyncRoute(async (req, res) => {
    const user = who.callerUser(req);
    const returning = user !== null;
    // Mint a guest cookie at first paint, but NEVER overwrite an identity that
    // is already signed. callerIdentity() would: it demotes a Spotify id whose
    // token is missing from the store to a fresh guest, and the store is on the
    // container disk, so every redeploy wipes it. This beacon fires on every
    // page load, so using it here logged the owner out of their own logs on the
    // first load after any deploy.
    if (!returning) who.newGuest(req, res);
    if (!(await who.isOwnerAccount(user))) {
      metrics.count("views");
      if (!returning) metrics.count("newVisitors");
    }
    res.status(204).end();
  }));

  // For an external uptime monitor. Unauthenticated on purpose: a pinger has no
  // cookie.
  //
  // 200/503 is the whole signal, so a free pinger's default "is it 200?" check
  // is enough. What makes it 503 is only what a human has to fix. Spotify's
  // daily quota is NOT in here: it clears itself, and paging someone at 3am for
  // it would train them to ignore the page that matters. Which checks fail it
  // and which are only reported lives in health.ts, with its test.
  //
  // The BODY is owner-only. Any one reading is boring; the set is not. `checks`
  // tells a stranger which of our credentials are configured, and `uptime`
  // tells them when the in-memory daily caps last went back to zero. Asked with
  // isOwner, not requireOwner: a monitor must get its 200/503, never a 401.
  router.get("/healthz", asyncRoute(async (req, res) => {
    const body = healthBody(
      {
        spotifyCredentials: spotify.credentialsConfigured(),
        // Present AND believed to work: when the last run failed on something
        // only a human can fix (outage.ts: a dead key, no credit, the model
        // gone), that is an outage. It went unnoticed for a day once because
        // only presence was checked.
        anthropicKey: curator.anthropicConfigured() && !outages.current(),
        // The owner token powers catalog search AND the owner gate, so on a
        // deployed host its absence is an outage, not a local-dev convenience.
        ownerToken: !config.deployed || spotify.isLoggedIn(),
        // Not refused: a login that was revoked still looks configured.
        spotifyLogins: !spotify.loginRefused(),
        // Ask about the HOST account itself. `hostUser()` falls back to the
        // owner when the host token is unset, so asking about that would answer
        // "yes" on exactly the deploy this check exists to notice.
        hostAccount: spotify.isLoggedIn("host"),
        // Reported only: config.ts says why a fallback key matters.
        sessionSecret: config.sessionKeyFrom === "SESSION_SECRET",
      },
      process.uptime(),
      // As resolved through `trust proxy`. The only way to learn from OUTSIDE
      // whether the host's proxy is really one hop: the owner opens /healthz
      // and should see their own public address. A private one means every
      // request is being attributed to the proxy, and the per-IP caps have
      // collapsed into one shared counter.
      req.ip
    );
    const full = await who.isOwner(req);
    res.status(body.ok ? 200 : 503).json(full ? body : publicHealthBody(body));
  }));

  return router;
}
