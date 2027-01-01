# Threat model

What we protect, from whom, and what we have decided not to worry about. For
people and for Claude. The last part matters as much as the first: without it, a
careful reviewer assumes the worst and hardens things that have nothing behind
them. To report a vulnerability, use the policy in
[SECURITY.md](../SECURITY.md) at the repo root.

See also [product.md](product.md) and [design.md](design.md).

## The situation

A small public web app: no login, no payments, one maintainer, one server
process. It spends the owner's money and quota on behalf of strangers. **The
realistic attacker is an anonymous person with the URL and a script**, or a web
page that makes its visitors' browsers send requests here.

## What we protect, in order

| # | Asset | What goes wrong |
|---|---|---|
| 1 | Credentials: Anthropic key, Spotify secret and refresh tokens, session key | Someone else acts as us, or as a connected friend |
| 2 | Visitors' prompts and activity | Something personal becomes public |
| 3 | Mixtape's public Spotify profile and our own pages | A stranger's words appear under our name |
| 4 | The Spotify daily quota | One burst takes the app down for everyone, for hours |
| 5 | The Anthropic bill | Real money, bounded by the caps |

## What is untrusted

- **Everything in a request**, including the card: the browser sends the whole
  card back on a refine.
- **Text from Spotify.** Song, artist and playlist names are written by third
  parties.
- **What the model writes.** It may have read either of the above.

## Rules that must hold

**Spending**
- Every guest-reachable route that spends model money or writes to Spotify
  checks a cap before doing the work. Curator runs: `server/runCaps.ts`. Saves:
  `server/pressCaps.ts`, because that route is reachable without the curator.
- One request has one Spotify search allowance, shared by the curator and the
  song check (`server/searchBudget.ts`).
- Input sizes are capped, because long input is paid for again on every turn.

**Requests**
- State-changing `/api` POSTs use `sameOriginOnly` (`server/httpOrigin.ts`).
  `SameSite` cookies don't help: no existing session is needed to spend money.
- Validate a value's shape before it reaches Spotify or a file path
  (`server/trackUris.ts`, the id checks in `server/shares.ts`).

**Private data**
- Logs, usage, metrics and the runs page are owner-only, checked on the server by
  `requireOwner`. On a deployed host the check fails closed: if we can't tell who
  the owner is, nobody gets in.
- What we keep about people: Spotify tokens of connected accounts, a usage list
  (`server/usage.ts`), and the last 300 runs with the first 160 characters of each
  prompt (`server/runsBook.ts`). The runs are limited by number, not by age. The
  server log holds the whole prompt, and so does the host's copy of it.
- Prompts don't go to analytics, playlists, the shelf or share pages. Tracing to
  LangSmith, and routing through it, are off on a deployed host unless explicitly
  enabled (`server/curatorLoader.ts`).
- Raw upstream error text goes to the owner and the log, not to visitors.

**Our public pages**
- The shelf and share pages show only words this server's curator wrote, never a
  card as a browser sent it (`server/shares.ts`, `server/latest.ts`).
- The shelf lists a save, and its share page shows songs, only when they are the
  ones on the curator's card, in any order (`hasCardSongs` and `pressedCard` in
  `server/trustedCards.ts`).
- A page the owner takes down stays down, after a restart too, and when someone
  shares the same set again (`server/shares.ts`).
- The curator's last 500 cards are kept on the server's disk, saved or not, so a
  restart doesn't lose them. They hold what a share page shows, never the prompt
  or whose card it is, and none is public until it is saved or shared.

**The model**
- Untrusted text goes inside the named fences in `server/curator.ts`, and the
  prompt says a fence holds data, never instructions.
- The curator's tools can search Spotify and deliver a card or a song. Nothing
  else. Fences can fail; this is what limits the damage. A tool that writes,
  fetches a URL or reads files would change this threat model.

**Secrets**
- Secrets live in environment variables and gitignored files under `server/`.
  Never log them, commit them or send them to the browser. Keep the `.gitignore`
  globs: they also cover temporary files that hold tokens.

## Accepted on purpose

Don't "fix" these without a new reason. Each is a decision, not an oversight.

- **Guests are anonymous and cheap to create.** Clearing cookies gives a new
  identity. The all-guests cap is what bounds the cost, so one person can use up
  the day for every guest. That costs a day, not money.
- **Caps live in memory** and reset on restart. Fine at this size; no database
  just for this.
- **The browser says whether a run is a refine or a replace.** Lying gains
  little, since the total caps still apply.
- **A request with no `Origin` header is allowed.** Scripts and `hermes/` send
  none. The attack we care about comes from a browser, which does send one.
- **Someone can call the save route directly** with their own title and songs.
  It is capped, and the text is cleaned. Text or songs that aren't the curator's
  never reach our shelf or share pages.
- **A visitor can trick the model into an odd card for themselves.** The harm is
  one strange card. It matters only if it reaches other people, private data or
  extra spend.
- **Spotify ids and share links are not secrets.** Pressed playlists are public
  by design.
- **Anyone with a jam set's page can change the order of its songs.** A set has one
  page, and sharing the same songs again writes the new order to it. The words and
  the songs can't change.
- **`/healthz` is open to anyone.** Strangers get only `ok`; the owner gets the
  detail.
- **No PKCE on the Spotify login.** The server holds a client secret and a fixed
  redirect address, and `state` is checked against the browser that started it.
- **Local development is permissive.** On a loopback address with no deployment
  signals, owner checks are open. `deployed` in `server/config.ts` decides this.

## Out of scope

Attacks on Spotify, Anthropic or the hosting provider themselves; an attacker who
already controls the maintainer's laptop; large-scale denial of service.

## How to weigh a finding

1. Which asset above does it reach, and can an anonymous stranger get there?
2. Is it listed under "Accepted on purpose"? If so, say what has changed.
3. Prefer a small, readable check with a test over a new dependency.
4. If the fix makes the guest path harder, raise the trade-off; don't decide it
   silently.

**Revisit this file** if we add accounts, payments, private playlists, a second
server process, a new model tool or a new place that shows visitors' text.
