// The owner's own pages: the log tail, the funnel, the runs and who has been
// using the app. Every one of them holds other people's prompts or activity, so
// every one answers only to the owner, and says so on its own first line.

import { Router } from "express";
import type { AppContext } from "../app.ts";
import { errorMessage } from "../errors.ts";
import { asyncRoute } from "../http/errors.ts";
import { sendEvent, startStream } from "../http/sse.ts";
import * as logbook from "../logbook.ts";

export function ownerRoutes({ who, inFlight, metrics, runsBook, usage }: AppContext): Router {
  const { requireOwner } = who;
  const router = Router();

  router.get("/api/logs", asyncRoute(async (req, res) => {
    if (!(await requireOwner(req, res))) return;
    res.json({ entries: logbook.since(Number(req.query.since) || 0) });
  }));

  // Live tail. `since` lets a reconnecting client resume without duplicating or
  // dropping lines it already has.
  router.get("/api/logs/stream", asyncRoute(async (req, res) => {
    if (!(await requireOwner(req, res))) return;
    inFlight.release(res); // a redeploy does not wait for this one
    startStream(res);
    for (const entry of logbook.since(Number(req.query.since) || 0)) {
      sendEvent(res, "log", entry);
    }
    // A quiet server would otherwise look like a dropped connection to any
    // proxy that times idle streams out.
    const beat = setInterval(() => sendEvent(res, "ping"), 25_000);
    const unsubscribe = logbook.subscribe((entry) => sendEvent(res, "log", entry));
    req.on("close", () => {
      clearInterval(beat);
      unsubscribe();
    });
  }));

  // The funnel: views → prompts → cards → saves, by day. Counts only, and still
  // nobody else's business.
  router.get("/api/metrics", asyncRoute(async (req, res) => {
    if (!(await requireOwner(req, res))) return;
    res.json(metrics.recent(30));
  }));

  // The fleet view (/runs). Polled, not streamed: one request is a whole
  // snapshot, so there is no stream to drain on a redeploy, nothing to resume,
  // and every poll passes the owner check again. `rev` short-circuits a poll
  // when nothing moved; `now` (server clock) lets the page grow running rows
  // between polls.
  router.get("/api/runs", asyncRoute(async (req, res) => {
    if (!(await requireOwner(req, res))) return;
    const rev = Number(req.query.rev);
    if (rev && rev === runsBook.rev()) return res.json({ unchanged: true, rev, now: Date.now() });
    try {
      res.json(runsBook.snapshot());
    } catch (err) {
      console.error("[runs] snapshot failed:", errorMessage(err));
      res.status(500).json({ error: "The runs record could not be read." });
    }
  }));

  // Who has been using the app: per-account login, run and save counts.
  router.get("/api/usage", asyncRoute(async (req, res) => {
    if (!(await requireOwner(req, res))) return;
    res.json({ users: usage.list() });
  }));

  return router;
}
