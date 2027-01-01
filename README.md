# Mixtape

[![CI](https://github.com/NadavGrossIL/mixtape-poc/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/NadavGrossIL/mixtape-poc/actions/workflows/ci.yml)

**Try it: <https://mixtape-poc-production.up.railway.app/>** It is free, with no
sign-up.

<img src="docs/readme-card.jpg" width="360" alt="A finished mixtape card on a phone: First Mile Boom Bap, eight 90s hip-hop tracks, each with album art and a one-line liner note, above a Save as a Spotify playlist button.">

Type a mood. Claude picks eight songs in a deliberate order and writes a line about
each, and one tap saves them as a real Spotify playlist. The interesting part is
around the model: plain code checks every card before it is accepted, every song is
looked up on Spotify, and daily limits keep the cost bounded while anyone can use it.

## How it works

1. The browser sends the prompt. The server checks today's limits, then answers with
   a stream of events, so every step on the screen is something that happened.
2. Claude runs as an agent with two tools: one searches Spotify, the other delivers
   the card ([ADR 0004](docs/decisions/0004-langgraph-agent-over-a-hand-written-loop.md)).
3. The songs appear while Claude is still writing them, because the server reads the
   unfinished card as it arrives.
4. Plain code checks the whole card. If a song is missing, or a note contradicts the
   search result it cites, the card goes back to Claude with the reason.
5. The server looks every song up on Spotify. A song it can't confirm stays on the
   card, tagged "not on Spotify".
6. One tap saves the card as a public playlist on Mixtape's own Spotify account. The
   visitor opens it there and taps **+** to keep it.

On the finished card:

- **Refine** it with a sentence, such as "more 90s". Claude writes the whole card
  again, and code compares the two. Only the songs that really changed are replaced
  and looked up. The others keep their note and their Spotify match.
- **Replace** one song with one tap. That run can deliver only one song, so it can't
  touch the other seven.
- **Drag** songs into another order, **undo** a change, or **share** the saved
  mixtape's own page, `/m/<id>`.
- **Jam mode** makes a set to play with friends, with links to chords and lyrics. It
  is off unless the server turns it on ([spec 0006](specs/0006-jam-session-set.md)).

[docs/architecture.md](docs/architecture.md) has a diagram, one request step by step,
where state lives, and what happens when something breaks.

## Worth a look

- **Eight required keys instead of an array.** A strict tool schema ignores
  `minItems`, and Claude closed the list after one song in 6 of 10 runs. With the
  keys `track1` to `track8`, all required, it was 0 of 10.
  [ADR 0001](docs/decisions/0001-keyed-object-over-array-in-tool-schema.md),
  `CURATOR_TOOL` in [server/curator.ts](server/curator.ts). An eval still counts
  how often the first try is accepted
  ([evals/graders/code/reliability.ts](evals/graders/code/reliability.ts)).
- **Doubtful songs are shown, not hidden.** A model can name a song that doesn't
  exist. Such a song keeps its place on the card with a tag, and the playlist leaves
  it out. What counts as the same song is in
  [server/trackMatch.ts](server/trackMatch.ts), and
  [its test](server/test/trackMatch.test.ts) is a table of real songs.
  [docs/product.md](docs/product.md).
- **Spending limits for strangers.** Nobody signs in, so anyone can spend the owner's
  money. There are daily limits for each visitor, each network and all guests
  together. The last one is sized to the Spotify search quota that the whole app
  shares. [ADR 0002](docs/decisions/0002-host-account-public-playlists-over-per-user-saves.md),
  [server/runCaps.ts](server/runCaps.ts), [server/searchBudget.ts](server/searchBudget.ts).
- **Route tests on the real server.** They start it as its own process, with a fake
  Spotify and a scripted model behind it, and also check what was *not* sent: a
  refused request must never reach the model.
  [server/test/routes.test.ts](server/test/routes.test.ts).
- **Evals that make cards once and grade them many times.** Making a card costs
  money. Grading a saved one again is mostly free. [evals/README.md](evals/README.md).
- **A threat model that says what is accepted.** It names what is protected and from
  whom, and which risks are left open on purpose, with the reason.
  [docs/security.md](docs/security.md).

## Run it without keys

You need Node 24 or newer: the server runs its TypeScript files directly, with no
build step.

```sh
(cd server && npm ci)
(cd client && npm ci)
```

Then, in two terminals:

```sh
cd server && MOCK_RUNS=1 npm run dev   # http://127.0.0.1:8888
cd client && npm run dev               # http://127.0.0.1:5173, open this one
```

`MOCK_RUNS=1` replays recorded runs. You can make, refine, replace and save, and
nothing calls Claude or Spotify, so the playlist link at the end leads nowhere. The
server warns about missing keys when it starts. That is expected here. A prompt with
`fail`, `slow` or `unsure` in it plays that case.

### Run it for real

1. In the [Spotify dashboard](https://developer.spotify.com/dashboard), create an app
   with the redirect URI `http://127.0.0.1:8888/callback`. The account that owns the
   app needs Spotify Premium.
2. Copy the example settings, then fill in `SPOTIFY_CLIENT_ID`,
   `SPOTIFY_CLIENT_SECRET` and `ANTHROPIC_API_KEY`:

   ```sh
   cp server/.env.example server/.env
   ```

3. Start both again, without `MOCK_RUNS`. Open <http://127.0.0.1:5173> and use the
   *connect your Spotify* link at the bottom of the page, once. The server needs one
   connected account to search Spotify.

Use `127.0.0.1`, not `localhost`: the login cookie belongs to that address. A new
mixtape costs about 8 cents (an estimate from tokens and list price) and 8 to 30
Spotify searches.

## Checks

```sh
npm run gate                    # type checks, all tests, the evals' own tests, the client build
cd server && npm test           # all tests, without the type checks and the build
cd client && npm run test:e2e   # browser tests, not part of the gate
```

The gate needs no keys and costs nothing, and CI runs exactly the same script. Its
first step fails when a protected file differs from `origin/main`. Once you have read
that change, `FACTORY_ASK_OK=1 npm run gate` lets it through.

The browser tests need a browser first, once:
`cd client && npx playwright install chromium --only-shell`.

## Evals

Tests cover what has one right answer. What the model writes is graded by evals
([ADR 0003](docs/decisions/0003-tests-vs-evals-split.md)). A run makes real cards and
saves them with everything the model searched. Code then grades most questions for
free. LLM judges only give advice, until they have been checked against a person's
labels. Four code checks can fail a report: songs, constraints, edits and privacy. A
person runs them, not CI, because new cards cost money.

[evals/README.md](evals/README.md) has one entry for each eval: the question, the
cost, the last result and what it can't see. The sets are still small, and the page
says which results are older than the curator's last change.

## How it was built

Mixtape was built with [Claude Code](https://claude.com/claude-code), and most commits
carry its co-author line. Three things check that work:

- **Protection tiers.** An agent never edits secrets, the CI file, its own settings, the
  eval gates or saved eval runs. It needs a person's approval for identity, spending
  limits, tokens, scripts and dependencies. The rest is free. [CLAUDE.md](CLAUDE.md)
  lists the tiers. Permission rules and the first step of the gate apply them.
- **One gate.** `npm run gate` is the same on a laptop and on every pull request.
- **A second review.** On 2026-08-30 an automated run took a written spec to a finished
  branch, and its own reviewer passed the branch with no findings. A second review
  before the merge found three real defects. Each was reproduced, fixed and given a
  test ([61141f5](https://github.com/NadavGrossIL/mixtape-poc/commit/61141f5) and the
  [run ledger](docs/factory/RUNS.md)).

## Deploy

One always-on service on Railway. `npm run build` at the root builds the client, and
`node server/index.ts` serves the page and the API. The setup steps and every
environment variable are in [docs/operations.md](docs/operations.md#deploy).

## Monitoring

`GET /healthz` answers 503 only for a problem that a person has to fix, so any uptime
monitor can watch it. Two views are for the owner only: the last 300 runs at `/runs`,
and the server's log with the daily counts, in a tab that `/?debug` turns on. More in
[docs/operations.md](docs/operations.md#monitoring).

## Sharing

Every mixtape is saved as a public playlist on Mixtape's own Spotify account, because
Spotify lets an app like this one connect only five accounts. Everyone else is a guest,
under the daily limits. The title and the one-line vibe are public. The prompt never
is. More in [docs/operations.md](docs/operations.md#sharing).

## Docs

- [docs/architecture.md](docs/architecture.md): the parts, one request, state, failures
- [docs/operations.md](docs/operations.md): deploy, monitor, share, every setting
- [docs/product.md](docs/product.md) and [docs/design.md](docs/design.md): what it is
  for, and how it looks and speaks
- [docs/security.md](docs/security.md): the threat model. To report a problem, see
  [SECURITY.md](SECURITY.md)
- [docs/decisions/](docs/decisions/): four decision records
- [evals/README.md](evals/README.md): every eval. [docs/evals/](docs/evals/) has the
  plan behind them
- [docs/playbooks/](docs/playbooks/): how to add a route or an eval case, or change the
  curator's prompt
- [docs/research/](docs/research/) and [docs/reviews/](docs/reviews/): notes from the
  time they were written, not kept up to date
- [specs/](specs/): one file for each larger feature
- [docs/factory/](docs/factory/): an experiment that takes a spec to a reviewed branch
- [tools/console/](tools/console/): a local page that draws the factory's runs.
  Optional, not part of the app
- [hermes/](hermes/): Mixtape as a skill for a chat agent. Optional, not part of the app

[MIT license](LICENSE).
