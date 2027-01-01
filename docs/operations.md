# Operations

How the live site is deployed, watched and shared. For how the parts work
together, read [architecture.md](architecture.md).

## Deploy

The site is one service on Railway that is always on. The root `package.json`
builds the client, and Express serves `client/dist` and the API from one address.

To set up a new host:

1. In the Spotify dashboard, register `https://<app-host>/callback` as a redirect
   URI of the app.
2. Get the owner's Spotify token. Run the app on your own machine, connect your
   Spotify once (README, *Run it for real*), then run
   `node scripts/list-tokens.ts --reveal`. The `refresh_token` it prints is
   `SPOTIFY_REFRESH_TOKEN` below. The deployed server signs itself in with it on
   every start.
3. Set the variables marked **needed** below.
4. Set the **Custom Start Command** (Settings → Deploy) to `node server/index.ts`.
   With the default, `npm start`, `npm` is the main process and the server never
   hears the stop signal.
5. Set `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=30`. On a redeploy the server stops
   taking new requests and waits up to 25 seconds for the open ones, so a run or
   a save is not cut in half. Railway's own wait is
   [0 seconds](https://docs.railway.com/deployments/reference).

To check steps 4 and 5, redeploy and look in the old deployment's log for
`[process] SIGTERM — draining N open request(s)`. Use the dashboard for step 4:
Railway has
[deprecated config files](https://docs.railway.com/reference/config-as-code).

### Environment variables

Locally these come from `server/.env`. An empty daily limit, a zero or a word
means the default.

| Variable | What it does |
| --- | --- |
| `HOST` | **Needed.** `0.0.0.0`, so the host's router can reach the server. Default `127.0.0.1` |
| `CLIENT_URL` | **Needed.** `/`. Where a Spotify sign-in returns to. Default `http://127.0.0.1:5173`, the dev client |
| `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET` | **Needed.** The Spotify app |
| `SPOTIFY_REDIRECT_URI` | **Needed.** `https://<app-host>/callback`. Default `http://127.0.0.1:8888/callback` |
| `SPOTIFY_REFRESH_TOKEN` | **Needed.** The owner's token. The server searches Spotify with it, and it decides who the owner is |
| `SPOTIFY_HOST_REFRESH_TOKEN` | **Needed before sharing widely.** The Mixtape account's token: every mixtape is saved into that account. Unset, the owner's own account is used. See [Sharing](#sharing) |
| `ANTHROPIC_API_KEY` | **Needed.** Pays for the model |
| `SESSION_SECRET` | **Needed.** Signs the cookie that says who a visitor is. Any long random value (`openssl rand -hex 32`). Without it the server signs with `APP_SECRET`, or else `SPOTIFY_CLIENT_SECRET`, and warns at boot: changing that secret then signs everyone out |
| `PORT` | Set by the host. Default 8888 |
| `DATA_DIR` | A folder that survives a restart, such as a Railway volume. Holds the daily counts (`.metrics.json`), the last 300 runs (`.runs.json`), the shelf (`.latest.json`), share pages (`shares/`), the curator's recent cards (`cards/`) and Spotify's answers to recent searches (`.search-cache.json`). Unset, they sit beside the code and every redeploy deletes them |
| `APP_SECRET` | Makes the site invite-only. The invite link is `https://<app-host>/?key=<APP_SECRET>`. Unset, the site is public and the daily limits protect it |
| `DEPLOYED` | `1` says that strangers can reach this server. The server works it out from `HOST`, `APP_SECRET` and `CLIENT_URL`. Set it yourself when a proxy stands in front of a loopback address: otherwise a server with no owner token shows the owner's pages to everyone |
| `GUEST_MIXTAPE_DAILY_CAP`, `GUEST_REFINE_DAILY_CAP`, `GUEST_REPLACE_DAILY_CAP` | Runs a day for one guest: new mixtapes (2), refines (2), one-song replaces (5) |
| `GUEST_IP_DAILY_CAP` | Guest runs a day from one IP address, all kinds together (20). It matters only when the next one is higher |
| `GUEST_TOTAL_DAILY_CAP` | Guest runs a day for everyone together (12). See [Sharing](#sharing) for why it is so low |
| `DAILY_GENERATIONS_PER_USER` | Runs a day for one connected account (25) |
| `JAM_MODE` | `1` turns jam mode on for everyone: a set to play with friends, with links out to chords and lyrics ([spec 0006](../specs/0006-jam-session-set.md)) |
| `JAM_INVITE` | At least 16 characters. Turns jam mode on only in a browser that has opened `/?jam=<JAM_INVITE>` |
| `LC_MODEL` | Runs another Claude model than `MODEL` in `server/curator.ts` |
| `LANGSMITH_TRACING`, `LANGSMITH_GATEWAY` | For debugging: send a copy of every run to LangSmith, or route the runs through it. On a deployed host the server removes them at boot, because both carry the visitor's prompt (`server/curatorLoader.ts`, which also has the older names) |
| `LANGSMITH_TRACE_VISITORS` | `1` allows both on a deployed host |
| `VITE_POSTHOG_KEY` | Read when the client is built. Turns on PostHog: clicks and named events, without cookies, replay or any text the visitor typed. PostHog's own project settings must allow cookieless events, or it drops them. Unset, PostHog is not loaded. With `npm run dev` it also needs `VITE_POSTHOG_DEV=1` |
| `VITE_POSTHOG_HOST` | PostHog's address, EU by default. The page's security policy also allows the US one (`server/http/security.ts`) |

Saving a playlist has its own limits, worked out from the ones above
(`server/pressCaps.ts`). All limits are counted in memory, so a restart sets them
back to zero.

A `.metrics.json`, `.runs.json`, `.latest.json`, `.usage.json` or `.tokens.json`
that the server can't read is not overwritten: it is renamed to end in `.bad`, the
log says so, and the server starts with an empty one.

Two files stay beside the code whatever `DATA_DIR` says: the Spotify tokens
(`.tokens.json`) and the usage list (`.usage.json`). A redeploy deletes them. The
owner's and the Mixtape account's tokens come back from the variables above; a
connected friend signs in again.

`MOCK_RUNS` and `MOCK_SPEED` replay recorded runs on your own machine. A deployed
host refuses them.

## Monitoring

**Is it up?** `GET /healthz` answers 200 when all is well and 503 when a person
has to fix something. Point any free uptime monitor at it. It needs no login and
no keyword rule.

A 503 has one of four causes:

| Check | It fails when |
| --- | --- |
| `spotifyCredentials` | the Spotify client id or secret is missing |
| `anthropicKey` | the key is missing, or Anthropic refused the last run and waiting won't help: a bad key, no credit left, a spend limit reached, or a model it no longer has. It passes again after a run succeeds |
| `ownerToken` | a deployed host has no owner token, so it can't search Spotify, and the owner's pages are closed to everyone |
| `spotifyLogins` | Spotify refused the owner's token, so nobody can make a mixtape, or the Mixtape account's, so nobody can save one. Make a new token the way [Deploy](#deploy) does, and change the variable |

Spotify's daily quota is left out on purpose. It clears by itself, and an alert
that nobody can act on teaches people to ignore alerts.

A stranger sees only `{ "ok": true }`. The owner sees the readings behind it:

```json
{ "ok": true, "uptime": 5231, "ip": "203.0.113.7",
  "checks": { "spotifyCredentials": true, "anthropicKey": true,
              "ownerToken": true, "spotifyLogins": true,
              "hostAccount": true, "sessionSecret": true } }
```

`hostAccount` and `sessionSecret` say whether those two variables are set. They
never cause a 503. `ip` is your address as the server sees it. Open the page from
outside: a private address there means the server sees the proxy instead of the
visitor, and all guests share one per-IP limit.

**What is going on?** Three views, for the owner only:

- `/runs`: the last 300 runs, with what was asked, how each ended, its time,
  tokens and estimated cost (`server/runsBook.ts`).
- The **logs** tab: the server's last 500 log lines, live. It shows in
  development, or in a browser tab where you opened the site with `/?debug`.
- The top of that tab: views, prompts, cards, refines, saves, errors and
  refusals, today and over 30 days (`server/metrics.ts`), and who has used the
  app (`server/usage.ts`).

The routes behind them (`/api/runs`, `/api/logs`, `/api/logs/stream`,
`/api/metrics`, `/api/usage`) check on the server that the caller is the owner:
the browser connected to the same Spotify account as `SPOTIFY_REFRESH_TOKEN`. A
deployed host without that token closes them to everyone, the owner included. On
your own machine, without that token, they are open.

## Sharing

**Where a mixtape goes.** Every mixtape is saved as a public playlist in the
Mixtape account, and the visitor adds it to their own library in Spotify with one
tap on **+**. Spotify lets this app connect five accounts, permanently, so it
can't write to a stranger's library
([ADR 0002](decisions/0002-host-account-public-playlists-over-per-user-saves.md)).
Never delete a saved playlist or make it private: both take it away from everyone
who kept it.

**What becomes public.** The title, the one-line vibe and the songs. The prompt
never does.

**Share pages.** `/m/<id>` shows a saved mixtape with its notes. A jam set can be
shared without saving it: its id has 23 characters, a playlist's has 22. A share
page shows only words this server's curator wrote (`server/shares.ts`).

**Taking one down.** The owner's **hide** button on the front page's shelf removes
the entry and its share page, and both stay gone after a restart. For a mixtape
that has left the shelf, the owner's browser can send its id to
`POST /api/latest/hide`. The playlist stays on Spotify.

**Why 12 guest runs a day.** Spotify gives the whole app a few hundred searches a
day, and one run costs 8 to 30 (30 is enforced for each request,
`server/sharedRun.ts`). Past the quota Spotify refuses every search for hours (it
once answered "try again in 19"), and the app is down for everyone. So the
ceiling fits the searches, not the bill.

**Public or invite-only.** Without `APP_SECRET` the address is the whole
invitation. With it, share `https://<app-host>/?key=<APP_SECRET>`: one tap lets
the visitor in and takes the key out of the address bar.

**Link previews.** The tags are in `client/index.html` and the image is
`client/public/og.png`, made from [og-source.html](launch/og-source.html). They
hold the live address, so change them if the domain changes. A share page gets
its own title and text (`server/routes/client.ts`).

**Starting from a playlist.** A connected visitor picks one from a list. A guest
pastes a link to a public playlist. Playlists made by Spotify itself can't be read
by an app of this kind.

### Set up the Mixtape account, once

1. Create a free Spotify account for the app. Only the owner of the Spotify app
   needs Premium.
2. Spotify dashboard → the app → **User Management** → add its name and email. It
   takes one of the five places.
3. Run the app on your own machine, connect with that account, run
   `node scripts/list-tokens.ts --reveal`, and put its `refresh_token` in
   `SPOTIFY_HOST_REFRESH_TOKEN`.

### Connect a friend

The owner and a few friends can connect their own Spotify, within the same five
places. They pick a starting playlist from a list, and a save also lands in their
own library.

1. Add the friend's name and Spotify email under **User Management**.
2. Send them the site's address with `/?debug` at the end. The line that connects
   Spotify shows only there and in development, because it fails for anyone not
   on the list.

A signed cookie remembers them for 30 days. After a redeploy they connect again,
and until then they are a guest. The owner's pages still open, until the owner makes
or saves a mixtape as a guest.
