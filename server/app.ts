// The HTTP app: which middleware runs, in which order, and which routes exist.
// Everything it needs is handed in, so importing this file starts nothing;
// index.ts builds the pieces and listens.

import express from "express";
import type { Express } from "express";
import type { Config } from "./config.ts";
import type { Curator } from "./curatorLoader.ts";
import { makeErrorHandler } from "./http/errors.ts";
import { makeGate } from "./http/gate.ts";
import { makeIdentity } from "./http/identity.ts";
import { makeInFlight } from "./http/inFlight.ts";
import { jsonBody, makeSameOriginOnly, noStore, securityHeaders } from "./http/security.ts";
import type { makeLatest } from "./latest.ts";
import type { makeMetrics } from "./metrics.ts";
import type { Recordings } from "./mockRuns.ts";
import type { makeOutageTracker } from "./outage.ts";
import type { makePressCaps } from "./pressCaps.ts";
import { authRoutes } from "./routes/auth.ts";
import { clientRoutes } from "./routes/client.ts";
import { ownerRoutes } from "./routes/owner.ts";
import { playlistRoutes } from "./routes/playlists.ts";
import { runRoutes } from "./routes/runs.ts";
import { sharedRoutes } from "./routes/shared.ts";
import { visitRoutes } from "./routes/visits.ts";
import type { makeRunCaps } from "./runCaps.ts";
import type { makeRunsBook } from "./runsBook.ts";
import type { makeShares } from "./shares.ts";
import type { makeTrustedCards } from "./trustedCards.ts";
import type { makeUsage } from "./usage.ts";

// What the server is made of, built once in index.ts.
export type Deps = {
  config: Config;
  // the curator's three calls (lc/curator-lc.ts, through curatorLoader.ts)
  agent: Curator;
  // recorded runs in place of real ones, local only (mockRuns.ts)
  mock: { speed: number; recordings: Recordings } | null;
  // today's allowances, in memory
  runCaps: ReturnType<typeof makeRunCaps>;
  pressCaps: ReturnType<typeof makePressCaps>;
  // the last Anthropic failure a person has to fix, for /healthz
  outages: ReturnType<typeof makeOutageTracker>;
  // the owner's records: the funnel, the newest runs, who has been here
  metrics: ReturnType<typeof makeMetrics>;
  runsBook: ReturnType<typeof makeRunsBook>;
  usage: ReturnType<typeof makeUsage>;
  // what the public pages show: the shelf, the share pages, and the curator's
  // own copy of each card that both are checked against
  latest: ReturnType<typeof makeLatest>;
  shares: ReturnType<typeof makeShares>;
  trustedCards: ReturnType<typeof makeTrustedCards>;
};

// The same, plus what a request needs answered.
export type AppContext = Deps & {
  who: ReturnType<typeof makeIdentity>;
  gate: ReturnType<typeof makeGate>;
  inFlight: ReturnType<typeof makeInFlight>;
  sameOriginOnly: ReturnType<typeof makeSameOriginOnly>;
};

// `inFlight` is how many requests are being answered, for the wait on a redeploy.
export function createApp(deps: Deps): { app: Express; inFlight: () => number } {
  const { config, metrics } = deps;
  const app = express();
  // a stranger is not owed the framework name
  app.disable("x-powered-by");
  // req.secure and req.ip must reflect the platform's TLS terminator, not the
  // internal hop
  app.set("trust proxy", 1);

  const ctx: AppContext = {
    ...deps,
    who: makeIdentity(config),
    gate: makeGate(config),
    inFlight: makeInFlight(),
    sameOriginOnly: makeSameOriginOnly(config.clientUrl),
  };

  app.use(ctx.inFlight.track);
  app.use(securityHeaders); // before anything can answer, refusals included
  app.use(["/api", "/auth"], noStore);
  app.use(jsonBody);
  app.use(ctx.gate.router); // before every route: in invite-only mode it covers them all
  app.use(visitRoutes(ctx));
  app.use(authRoutes(ctx));
  app.use(ownerRoutes(ctx));
  app.use(sharedRoutes(ctx));
  app.use(playlistRoutes(ctx));
  app.use(runRoutes(ctx));
  app.use(["/api", "/auth"], (_req, res) => {
    res.status(404).json({ error: "No such route.", code: "not-found" });
  });
  app.use(clientRoutes(ctx)); // after every route: it answers any path left
  app.use(makeErrorHandler(() => metrics.count("errors")));

  return { app, inFlight: ctx.inFlight.size };
}
