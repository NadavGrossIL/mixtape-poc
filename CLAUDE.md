# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Mixtape: prompt → Claude-curated 8-track card → real Spotify playlist. This
file is a map. The reasoning lives next to the code as comments; read those.

## Where things live

- `server/` — Express on 8888, plain `.ts` run by Node 24 (no build step).
  `index.ts` all routes + gate/identity/caps wiring · `curator.ts` the
  curator's rules: prompt, the three tool schemas, the card check (no model
  call in it) · `lc/curator-lc.ts` the LangChain/LangGraph agent that runs
  them, the only curator; its small decisions are pure
  files beside it (`cardStream.ts` `cardDiff.ts` `replaceSong.ts`
  `searchStep.ts` `modelCall.ts` `threads.ts` `runLog.ts`), and `lc/first-agent.ts`
  `card-agent.ts` `press-agent.ts` are lesson files, never wired in ·
  `curatorLoader.ts` loads the agent behind the LangSmith tracing guard
  (tracing is forced off on a deployed host unless
  `LANGSMITH_TRACE_VISITORS=1`) · `spotify.ts` OAuth, search cache,
  quota breaker, playlist writes · `caps.ts` `pressCaps.ts` `session.ts`
  `usage.ts` `metrics.ts` `health.ts` `logbook.ts` `searchBudget.ts`
  `httpOrigin.ts` `trackUris.ts` `gateThrottle.ts` `drain.ts` `outage.ts`
  `errors.ts` pure helpers (`errors.ts` reads `status` / `message` /
  `quotaExceeded` off a caught value, so no route needs `catch (err: any)`) ·
  `wire.ts` the zod schema of the card on the wire and the one accent list;
  `/api/adjust/stream` parses the card it is sent with it ·
  `replacePosition.ts` which row a one-song replace is for ·
  `sharedRun.ts` what a run does around the model — the search allowance
  (`REQUEST_SEARCH_BUDGET`), merging a refine, resolving changed rows —
  shared by the routes and `evals/generate.ts`, so the evals measure what a
  visitor gets; it must never import `lc/curator-lc.ts` · `test/`
  unit tests (`node:test`). Replacing one song is its own run: `replaceTrack`
  in `curator-lc.ts` delivers one track through `replace_track`, and code puts
  it in the row; a typed refine (`adjustCard`) delivers the whole card and is
  diffed. `runCaps.ts` is the daily cap on curator runs, per kind for guests
  (2 new mixtapes, 2 refines, 5 replaces, each refused in its own words) under
  per-IP and all-guests totals; `caps.ts`'s `makeCaps` backs only
  `pressCaps.ts`, which caps `/api/playlist`, the one paid route reachable
  without the curator; `jamMode.ts` (`specs/0006`) decides who gets jam mode —
  `JAM_MODE=1` everyone, or `JAM_INVITE` (16+ chars) only browsers that opened
  `/?jam=<secret>` — and which curator rules a run gets (`systemFor` in
  `curator.ts`; the mix prompt is byte-identical, tested); `shares.ts` is the
  `/m/<id>` share page, which shows only words this server's curator wrote
  (`trustedCards.ts`): a 22-char id is a Spotify playlist, a 23-char id is a
  jam set shared without saving, via `POST /api/share` (no model or Spotify
  call, no caps); `metrics.ts` is the per-day funnel
  (`makeMetrics({ dir, today })`, `DATA_DIR` or beside the code — an
  ephemeral disk resets it); `health.ts` decides what `/healthz` fails on
  and what a stranger is allowed to see of it; `searchBudget.ts` is the one
  per-request Spotify allowance the curator loop and track resolution both
  spend from, so one run can't trip the quota breaker for everyone;
  `httpOrigin.ts` is the cross-site rule for the state-changing POSTs;
  `trackUris.ts` validates `uris` before Spotify sees them; `gateThrottle.ts`
  rate-limits `/gate` guessing; `drain.ts` is the bounded wait the SIGTERM
  handler in `index.ts` uses so a Railway redeploy lets in-flight SSE runs
  finish, inert until `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` ≥ 30 on the
  service; `heartbeat.ts` writes an SSE comment (`: ping`) every 15 s on the
  generate and adjust streams until the response closes, so a proxy does not
  take a quiet run for idle; it bypasses `sseSend`, so the runs book never
  records it, and every stream reader must skip comments; `outage.ts` classifies an Anthropic auth/billing failure so
  `/healthz` goes 503 for it and the visitor is told "our side, not yours".
  Session cookies carry a signed issued-at and expire (`SESSION_MAX_AGE_MS` in
  `session.ts`); the `Set-Cookie` `Max-Age` in `index.ts` is derived from it.
  `SESSION_SECRET` is the signing key; unset, it falls back to `APP_SECRET`
  then `SPOTIFY_CLIENT_SECRET`, which a deployed host warns about at boot.
- `client/` — Vite + React 19. One main screen, plus `/m/<id>` (a shared
  mixtape) and `/runs` (the owner's view of every run), chosen by path in
  `src/main.tsx`; there is no router. `src/App.tsx` is the composition
  root: the prompt, the card, the hint and the live region, one hook per
  concern, and the screen's layout · `src/hooks/` one hook per concern
  (session, shelf, recent, page view, seed picker, generation,
  refine, save, unsaved-card guard) · `src/components/` one component per
  surface, the log console included · pure modules flat in `src/`,
  unit-tested from `server/test/` (so no `react`, no DOM, `.ts` on internal
  imports): `card.ts` `seed.ts` `runFailure.ts` `failures.ts` `recent.ts`
  `latest.ts` `share.ts` `currentCard.ts` (the card survives a link out and
  Back) `jamLinks.ts` `jamNow.ts` and the run reducers `generationRun.ts`
  `refineRun.ts` `saveRun.ts` · `debug.ts` is the `?debug` switch for the
  log console · `analytics.ts` (2026-11-23) is PostHog product analytics:
  clicks and the named run events (no session replay: it does not work
  without cookies), off unless `VITE_POSTHOG_KEY`
  is set at build time, cookieless, never sends prompt text, never counts
  the owner; `server/metrics.ts` stays the funnel's source of truth. `src/types.ts` declares the card on its own instead of
  importing `server/wire.ts`: the production build compiles the client
  before `server/node_modules` exists, so even a type-only import of a file
  that imports zod fails the deploy; `server/test/wire.test.ts` fails the
  typecheck if the two ever differ. Tokens in `src/styles/tokens.css` (all
  CSS under `src/styles/`, one file per surface, layered via `index.css`).
  Dev proxy in `vite.config.ts`; served from Express when built.
  `e2e/` (2026-12-25) holds the Playwright browser tests, `npm run test:e2e`:
  not in the gate or CI, on their own port (5199), and every `/api` and
  `/auth` call must be answered by the test or aborted — Vite proxies them to
  8888, where a real server would start a paid run.
- `evals/` — rebuilt December 2026; `evals/README.md` has one entry per
  eval and `docs/evals/rebuild-plan.md` the plan. Make cards once, grade
  many times: `generate.ts --cases <names>` runs the real curator over those
  files in `cases/` (without `--cases` it runs the old `prompts.json`) and
  saves every card with its searches, tries, time and tokens in `runs/`
  (costs money and the live site's Spotify quota); `grade.ts` runs the
  `graders/code/` graders for free into `grades/`; `graders/judge/` are the
  paid LLM judges, advisory until checked against a person's labels
  (`graders/human/`); `report.ts` prints counts, never one overall score.
  `tests/` are the graders' own tests, run by `selftest.ts` (offline, in the
  gate). Until stage 6 the old scripts — `judge.ts` `aggregate.ts`
  `grounding.ts` `reliability.ts` over `prompts.json`, `fit.ts` over
  `fit-prompts.json` — still work. `thresholds.json` holds the gates of
  both: the old scripts read its `aggregate` and `reliability` keys,
  `report.ts` reads `report` (four gates, and one failure makes it exit 1).
- `docs/` — `reviews/` (2026-08-14 audit) · `research/` · `decisions/`
  (ADRs) · `playbooks/` (how we do X) · `factory/plan.md` (this workflow).
- `specs/` — feature tickets, from `specs/_template.md`.
- `.claude/skills/` — `/spec`, `/implement`, `/review` (the factory line, M3);
  `.claude/agents/reviewer.md` is the read-only reviewer `/review` calls.
- `scripts/` — `eval-baseline.sh` (one-shot, quota-preflighted),
  `list-tokens.ts` (masks the refresh token; `--reveal` prints it in full,
  which the README's deploy step needs once). `hermes/` — a client of the
  public API, touches nothing in the app.

## Run and verify

```sh
cd server && npm run dev             # http://127.0.0.1:8888
cd client && npm run dev             # open on 127.0.0.1, never localhost
cd server && npm test                # unit tests + evals selftest, offline
cd server && node --test test/caps.test.ts   # one test file
npm run typecheck                    # server; client: cd client && npm run typecheck
node evals/selftest.ts               # harness logic, no keys, no cost
cd client && npm run build           # tsc -b && vite build
npm run gate                         # all of the above, cheapest first, stops at first failure
cd client && npm run test:e2e        # browser tests, not in the gate; once: npx playwright install chromium --only-shell
```

CI (`.github/workflows/ci.yml`) runs `npm run gate` and nothing else. Evals
are not in CI — they cost money (`docs/playbooks/change-the-curator-prompt.md`).

## Protection tiers (enforced by `.claude/settings.json` permission rules)

- **never** — `evals/thresholds.json`, `evals/runs/**`,
  `evals/baseline-logs/**`, `.github/**`, `.claude/**`,
  `server/.env*`. Edited by a human, outside the agent. Deny rules; they
  also catch `cat`/`sed`/`>`/`>>` in Bash (verified 2026-08-28).
- **ask** — `server/session.ts`, `server/caps.ts`, `server/runCaps.ts`,
  `server/env.ts`, `server/spotify.ts` (identity, caps, tokens), `scripts/**`, every
  `package.json`, `factory.config.json`, and `CLAUDE.md` — this
  file, which every session reads first, so a wrong line here misleads
  every session after it; an agent proposes the edit and a human approves
  it in the moment (moved off **never** 2026-09-01, so a capability that
  ships also lands in the map above instead of waiting to be noticed).
  `scripts/**`, `package.json` and `factory.config.json` joined the tier on
  2026-09-01: `npm run gate` is one of the seven commands the factory's Bash
  allowlist admits and it runs `scripts/gate.sh`, so a free-tier `gate.sh` (or
  an npm script it invokes) is an arbitrary shell out of an allowed command —
  including `cat server/.env` — and the same edit disables step 0, since
  `gate.sh` is what calls it. `factory.config.json` sets the *next* run's
  `permissionMode` and budget, which no in-run check would ever see.
  Both layers — the `scripts/protected-check.sh` gate check and the matching
  `Edit(...)` rules in `.claude/settings.json` — are in place since
  2026-09-01 (`d768ccf`). That pass left one eval run half done
  (`docs/factory/security-never-tier-patches-2026-09-01.md`); its cards came
  from the hand-written curator removed on 2026-11-21 (`4dde7f7`), so
  grading them says nothing about today's.
  Ask rules stop the Edit
  tool only — a Bash redirect walks past them — so `npm run gate` step 0
  fails when any of them except `CLAUDE.md` differs from `origin/main`; a
  human passes it with `FACTORY_ASK_OK=1`. It runs in CI too, but only because
  `.github/workflows/ci.yml` sets `fetch-depth: 0` — the default shallow
  checkout has no `origin/main` to diff against and the check silently
  passes whatever the PR touches (it did, until #11). Factory runs: `--permission-mode acceptEdits`
  plus the enumerated Bash allowlist in `.claude/settings.json`.
- **free** — everything else.

## Read before touching

- A feature or visitor-facing copy → `docs/product.md`; anything on screen →
  `docs/design.md`; a route, a cap, visitor data or a model tool →
  `docs/security.md` (the threat model, including what is accepted on purpose).
  A change that makes a line there untrue updates it in the same commit;
  `server/test/principlesDocs.test.ts` catches what code can check
- Any route → `docs/playbooks/add-a-server-route.md`
- `evals/prompts.json` → `docs/playbooks/add-an-eval-case.md`
- `server/curator.ts`, `server/lc/curator-lc.ts`, `server/lc/cardDiff.ts`,
  `server/lc/replaceSong.ts` (anything the model is sent) → `docs/playbooks/change-the-curator-prompt.md`
- Why it is shaped this way → `docs/decisions/` (three ADRs), `README.md`
- Path-scoped gotchas load on their own from `.claude/rules/`
  (`curator.md`, `spotify.md`, `evals.md`).
