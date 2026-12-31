// Mixtape's server: builds the pieces, starts the app, and ends it cleanly.
// What it serves is in app.ts; one file per group of routes is in routes/.

import "./env.ts"; // first: it loads server/.env before anything below reads it

import path from "node:path";
import { createApp } from "./app.ts";
import { bootLines, readConfig } from "./config.ts";
import * as curator from "./curator.ts";
import { loadCurator } from "./curatorLoader.ts";
import { drain } from "./drain.ts";
import { makeLatest } from "./latest.ts";
import * as logbook from "./logbook.ts";
import { makeMetrics } from "./metrics.ts";
import * as mockRuns from "./mockRuns.ts";
import { makeOutageTracker } from "./outage.ts";
import { makePressCaps } from "./pressCaps.ts";
import { guestTotal, makeRunCaps, runLimitsFrom } from "./runCaps.ts";
import { makeRunsBook, tapTokens } from "./runsBook.ts";
import { makeShares } from "./shares.ts";
import * as spotify from "./spotify.ts";
import { makeTrustedCards } from "./trustedCards.ts";
import * as usage from "./usage.ts";

// Tee console.* into the in-app logbook before anything logs, so even the
// startup warnings are readable from the browser.
logbook.patchConsole();

// Process-level safety nets. The asymmetry is deliberate: the daily caps and
// the Spotify quota breaker live in memory, so a crash resets today's guest
// budget for everyone — worse than one leaked promise. An unhandled rejection
// is logged and the process carries on. After an uncaught exception the state is
// undefined, so we log, exit 1 and let the host restart the container.
process.on("unhandledRejection", (reason) => {
  const msg = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
  console.error("[process] unhandled rejection:", msg);
});
process.on("uncaughtException", (err) => {
  console.error("[process] uncaught exception, exiting:", err.stack ?? String(err));
  process.exit(1);
});

const config = readConfig(process.env, import.meta.dirname);
const dir = config.dataDir;

const metrics = makeMetrics({ dir });
const model = process.env.LC_MODEL || curator.MODEL;
const runsBook = makeRunsBook({ dir, model });
// Token counts reach the runs book from the curator's own per-run log line.
logbook.subscribe(tapTokens);
process.on("exit", () => {
  metrics.flush();
  runsBook.flush();
});

// Mock runs: MOCK_RUNS=1 replays recorded runs instead of paying the model and
// Spotify, for clicking through the UI locally. Refused on a deployed host.
const mockSwitch = mockRuns.mockSwitch(process.env, config.deployed);
if (!mockSwitch.on && mockSwitch.refused) console.error(mockSwitch.refused);
const mock = mockSwitch.on
  ? { speed: mockSwitch.speed, recordings: mockRuns.loadRecordings(path.join(import.meta.dirname, "mock")) }
  : null;
if (mock) console.warn(mockRuns.banner(mock.speed));

// Saving keeps its own ledger, derived from the same numbers: /api/playlist is
// reachable without ever calling the curator, so the run caps never see it
// (pressCaps.ts). Its per-guest figure is every kind of run added up, so a guest
// who used all of them can still save the last card.
const limits = runLimitsFrom(process.env);
const pressCaps = makePressCaps({
  perAccount: limits.perAccount,
  perGuest: guestTotal(limits),
  perIp: limits.perIp,
  allGuests: limits.allGuests,
});

// `curator` is the curator's rules, no model and no LangChain in it; `agent` is
// what runs them. loadCurator guards LangSmith tracing before LangChain loads.
const agent = await loadCurator({ deployed: config.deployed });

const facts = {
  spotifyCredentials: spotify.credentialsConfigured(),
  ownerAccount: spotify.isLoggedIn(),
  hostAccount: spotify.isLoggedIn("host"),
  anthropicKey: curator.anthropicConfigured(),
};
for (const { level, line } of bootLines(config, facts)) console[level](line);
// The line to look for in a deploy's log: which agent and model are serving.
console.log(`[config] curator: LangChain agent, model ${model}`);

const { app, openStreams } = createApp({
  config,
  agent,
  mock,
  runCaps: makeRunCaps(limits),
  pressCaps,
  outages: makeOutageTracker(),
  metrics,
  runsBook,
  usage,
  latest: makeLatest({ dir }),
  shares: makeShares({ dir }),
  trustedCards: makeTrustedCards(undefined, undefined, dir),
});

const server = app.listen(config.port, config.host, () => {
  console.log(`Mixtape server listening on http://${config.host}:${config.port}`);
});

// The host sends SIGTERM on every redeploy. Stop taking new connections, wait
// for the streams doing paid work to finish, up to 25 s, then exit 143 —
// through process.exit, so the "exit" handlers (the flushes above, the search
// cache in spotify.ts) still run. It only buys anything once the host waits as
// well: RAILWAY_DEPLOYMENT_DRAINING_SECONDS >= 30 (drain.ts, README → Deploy).
const DRAIN_MAX_MS = 25_000;
process.once("SIGTERM", async () => {
  console.log(`[process] SIGTERM — draining ${openStreams()} open stream(s), up to ${DRAIN_MAX_MS}ms`);
  server.close();
  const r = await drain({ openStreams, maxWaitMs: DRAIN_MAX_MS });
  if (r.reason === "timeout") {
    console.warn(`[process] drain timed out after ${r.waitedMs}ms with ${r.left} stream(s) open`);
  } else {
    console.log(`[process] drained in ${r.waitedMs}ms`);
  }
  process.exit(143);
});
