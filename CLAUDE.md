# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Mixtape: prompt → Claude-curated 8-track card → real Spotify playlist. This file
is a map. How the parts work together is in `docs/architecture.md`. Why a line is
the way it is stands next to it as a comment; read those.

## Where things live

### `server/` — Express on 8888, plain `.ts` run by Node 24 (no build step)

Starting up:

- `index.ts` builds the pieces, starts and stops · `app.ts` the middleware in
  order, and the routes · `config.ts` the environment, and the `[config]` lines at
  boot · `env.ts` loads `server/.env` before anything reads it
- `http/` what every route shares: gate, identity, cookies, SSE, errors, security
  headers, the open requests · `routes/` one file per group of routes

The curator:

- `curator.ts` its rules: the prompt, the three tool schemas, the card check. No
  model call in it · `noteGrounding.ts` checks a note against the search result its
  song cites · `jamMode.ts` who gets jam mode, and which rules a run gets
  (`specs/0006-jam-session-set.md`)
- `lc/curator-lc.ts` the LangGraph agent that runs the rules, the only curator. Its
  small decisions are pure files beside it: `cardStream.ts` `cardDiff.ts`
  `replaceSong.ts` `searchStep.ts` `modelCall.ts` `threads.ts` `runLog.ts`
  `escapes.ts`. `first-agent.ts` `card-agent.ts` `press-agent.ts` are lesson files,
  never wired in
- `curatorLoader.ts` loads the agent behind the LangSmith guard: on a deployed host
  tracing is off unless `LANGSMITH_TRACE_VISITORS=1`
- `sharedRun.ts` what a run does around the model: the search allowance
  (`REQUEST_SEARCH_BUDGET`), merging a refine, resolving the changed rows. The routes
  and `evals/generate.ts` share it, so the evals measure what a visitor gets. It must
  never import `lc/curator-lc.ts`
- A typed refine (`adjustCard`) delivers the whole card, and code compares the two.
  Replacing one song (`replaceTrack`) is a run of its own: it delivers one track
  through `replace_track`, and code puts it in the row (`replacePosition.ts`)
- `mockRuns.ts` replays recorded runs without keys (`MOCK_RUNS=1`)

Spotify:

- `spotify.ts` login, search cache, quota breaker, playlists · `trackMatch.ts` is
  this result the song on the card? (pure) · `searchBudget.ts` one search allowance
  per request, for the curator and the check together · `trackUris.ts`
  `playlistDescription.ts` what a save may send

Limits and safety:

- `runCaps.ts` the daily cap on curator runs, per kind for guests, under a total per
  IP and one for all guests · `pressCaps.ts` (with `caps.ts`) the cap on saves:
  `/api/playlist` is the one paid route that needs no curator run
- `session.ts` the signed cookie · `httpOrigin.ts` the cross-site rule for POSTs ·
  `gateThrottle.ts` slows down guessing at `/gate` · `wire.ts` the zod schema of the
  card on the wire, and the accent list

What is kept, and what the owner sees:

- `jsonFile.ts` how a store reads and writes its file · `metrics.ts` the daily
  funnel · `usage.ts` who used it · `runsBook.ts` the last 300 runs, for `/runs` ·
  `latest.ts` the front page's shelf · `logbook.ts` the log tail
- `shares.ts` the `/m/<id>` pages. They show only words this server's curator wrote
  (`trustedCards.ts`). A 22-character id is a playlist, a 23-character id is a jam set
  shared without saving
- `health.ts` what `/healthz` fails on, and what a stranger may see of it ·
  `outage.ts` is an Anthropic failure ours? · `failureCode.ts` the `code` sent with
  each failure · `errors.ts` reads a caught value, so nothing needs
  `catch (err: any)` · `runTrace.ts` what the browser is told about a run
- `heartbeat.ts` an SSE comment every 15 s, so every stream reader must skip
  comments · `drain.ts` a redeploy waits for the open runs, once
  `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` is 30 or more

Tests: `test/` has the unit tests (`node:test`), and `routes.test.ts`, which runs the
real server over HTTP against the fakes in `test-support/`.

### `client/` — Vite + React 19

- `src/main.tsx` picks the page by path, there is no router: the main screen,
  `/m/<id>` a shared mixtape, `/runs` the owner's view of the last 300 runs
  (`src/runs/`)
- `src/App.tsx` the composition root · `src/hooks/` one hook per concern ·
  `src/components/` one component per surface
- Most other modules in `src/` are tested from `server/test/`, so those import no
  `react` and use `.ts` on internal imports. `generationRun.ts` `refineRun.ts`
  `saveRun.ts` are the run reducers, `messages.ts` has the words for every failure,
  `currentCard.ts` keeps the card over a link out and Back
- `src/analytics.ts` PostHog: clicks and the named run events. No replay, no cookies,
  no text the visitor typed, never the owner. Off unless `VITE_POSTHOG_KEY` is set
  when the client is built. `server/metrics.ts` is the source of truth for the funnel
- `src/types.ts` declares the card on its own instead of importing `server/wire.ts`:
  the production build compiles the client before `server/node_modules` exists, so
  even a type-only import of a file that imports zod fails the deploy.
  `server/test/wire.test.ts` fails the typecheck if the two ever differ
- `src/styles/` all CSS, one file per surface, layered by `index.css`; the tokens are
  in `tokens.css`
- `e2e/` the browser tests (Playwright), on their own port (5199). Every `/api` and
  `/auth` call must be answered by the test or aborted: Vite proxies them to 8888,
  where a real server would start a paid run

### `evals/` — make cards once, grade them many times

`evals/README.md` has one entry per eval.

- `generate.ts --cases <names>` runs the real curator over those files in `cases/`
  and saves every card in `runs/`. It costs money and the live site's Spotify quota.
  Without `--cases` it runs the old `prompts.json`
- `grade.ts` runs the free `graders/code/` into `grades/` · `graders/judge/` the paid
  LLM judges, advice until checked against a person's labels (`graders/human/`) ·
  `report.ts` prints counts, never one overall score, and applies the gates
- `tests/` the graders' own tests, run by `selftest.ts` (offline, in the gate)
- `judge.ts` `aggregate.ts` `grounding.ts` `reliability.ts`, over `prompts.json`, and
  `fit.ts`, over `fit-prompts.json`, are the old harness. They go in stage 6 of
  `docs/evals/rebuild-plan.md`
- `thresholds.json` holds the gates: `report` for `report.ts`, `aggregate` and
  `reliability` for the old scripts

### The rest

- `docs/` `architecture.md` · `operations.md` (deploy, every setting, monitoring,
  sharing) · `product.md` `design.md` `security.md` (the principles) · `decisions/`
  (ADRs) · `playbooks/` (how we do X) · `factory/` (this workflow) · `reviews/` and
  `research/` (dated, not kept up)
- `specs/` feature tickets, from `specs/_template.md`
- `.claude/` the factory line: `skills/` (`/spec`, `/implement`, `/review`),
  `workflows/`, and the read-only reviewers in `agents/`
- `scripts/` the gate, the factory driver, `eval-baseline.sh`, and `list-tokens.ts`,
  which hides the refresh token unless it gets `--reveal`
- `hermes/` a client of the public API, and `tools/console` a viewer of factory runs.
  Both are optional and not part of the app

## Run and verify

```sh
cd server && npm run dev             # http://127.0.0.1:8888
cd client && npm run dev             # open on 127.0.0.1, never localhost
cd server && npm test                # unit tests + evals selftest, offline
cd server && node --test test/caps.test.ts   # one test file
npm run lint                         # oxlint, the whole repo (.oxlintrc.json)
npm run typecheck                    # server; client: cd client && npm run typecheck
node evals/selftest.ts               # harness logic, no keys, no cost
cd client && npm run build           # tsc -b && vite build
npm run gate                         # all of the above, cheapest first, stops at first failure
cd client && npm run test:e2e        # browser tests, not in the gate; once: npx playwright install chromium --only-shell
```

CI (`.github/workflows/ci.yml`) runs the gate. Evals are not in CI — they cost
money (`docs/playbooks/change-the-curator-prompt.md`).

## Protection tiers

Enforced by the permission rules in `.claude/settings.json`.

- **never** — `evals/thresholds.json`, `evals/runs/**`, `evals/baseline-logs/**`,
  `.github/**`, `.claude/**`, `server/.env*`. A human edits these, outside the agent.
  The deny rules also catch `cat`, `sed`, `>` and `>>` in Bash (verified 2026-08-28).
- **ask** — `server/session.ts`, `server/caps.ts`, `server/runCaps.ts`,
  `server/env.ts`, `server/spotify.ts` (identity, limits, tokens), `scripts/**`, every
  `package.json`, `factory.config.json` and `CLAUDE.md`. The agent proposes the edit
  and a human approves it in the moment.
- **free** — everything else.

Scripts and packages are in **ask** because the factory's agent may run
`npm run gate`, which runs `scripts/gate.sh` and the npm scripts it calls. Whoever
edits those gets a shell, and can switch this check off. `factory.config.json` sets
the next run's permissions and budget. A wrong line in this file misleads every
session after it.

Ask rules stop only the Edit tool; a Bash redirect walks past them. So step 0 of the
gate (`scripts/protected-check.sh`) fails when an ask-tier file differs from
`origin/main`, and a human passes it with `FACTORY_ASK_OK=1`. In CI this needs
`fetch-depth: 0`: without `origin/main` there is nothing to compare with, and the
check passes whatever the pull request touches.

Factory runs use `--permission-mode acceptEdits` and the Bash allowlist in
`.claude/settings.json`.

## Read before touching

- A feature or visitor-facing copy → `docs/product.md`; anything on screen →
  `docs/design.md`; a route, a cap, visitor data or a model tool →
  `docs/security.md` (the threat model, including what is accepted on purpose).
  A change that makes a line there untrue updates it in the same commit;
  `server/test/principlesDocs.test.ts` catches what code can check
- Any route → `docs/playbooks/add-a-server-route.md`
- `evals/cases/*.json`, `evals/prompts.json` → `docs/playbooks/add-an-eval-case.md`
- `server/curator.ts`, `server/lc/curator-lc.ts`, `server/lc/cardDiff.ts`,
  `server/lc/replaceSong.ts` (anything the model is sent) →
  `docs/playbooks/change-the-curator-prompt.md`
- A deploy step or a setting → `docs/operations.md`
- How it works → `docs/architecture.md`; why it is shaped this way →
  `docs/decisions/` (four ADRs)
- Path-scoped gotchas load on their own from `.claude/rules/`
  (`curator.md`, `spotify.md`, `evals.md`).
