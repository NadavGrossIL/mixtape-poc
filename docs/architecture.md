# Architecture

Mixtape is one Node process. It serves the React page, answers the API, runs the
curator, and keeps its state in memory and in small JSON files. There is no
database and no job queue. How the live site is run is in
[operations.md](operations.md).

```mermaid
flowchart TB
  page["React page<br/>client/src"]
  routes["Express routes<br/>server/routes"]
  limits["Who is asking, daily limits<br/>server/http, server/runCaps.ts"]
  agent["Curator agent<br/>server/lc/curator-lc.ts"]
  spotify["Spotify client<br/>server/spotify.ts"]
  files[("JSON files<br/>counts, runs, shared cards")]
  claude["Claude API"]
  web["Spotify Web API"]

  page -- "POST, answered as a stream" --> routes
  routes --> limits
  routes --> agent
  routes --> spotify
  routes --> files
  agent --> claude
  agent --> spotify
  spotify --> web
```

The curator is split in two. `server/curator.ts` holds the rules: the prompt, the
tool definitions and the check of a finished card. It never calls a model, and
neither does `server/noteGrounding.ts`, the part of the check that reads the notes.
`server/lc/curator-lc.ts` is the LangGraph agent that runs those rules
([ADR 0004](decisions/0004-langgraph-agent-over-a-hand-written-loop.md)).
[CLAUDE.md](../CLAUDE.md) maps every file.

## One request, from POST to `done`

A POST to `/api/generate/stream`, handled in `server/routes/runs.ts`:

1. **Refuse for free.** A request from another site, a prompt that is missing or
   too long, or a bad playlist link gets a plain JSON error. Nothing is counted.
2. **Check today's limits,** then count the run before any paid work starts
   (`server/runCaps.ts`).
3. **Open the stream.** From here every step is a server-sent event. A comment
   line goes out at a fixed interval, so that no proxy takes a quiet run for a
   dead one (`server/heartbeat.ts`).
4. **Let the model work in rounds.** In a round it searches Spotify or delivers
   the card through a tool. It has `ROUND_LIMIT` rounds, and the last two offer
   only the delivery tool. Each round sends the whole conversation again, so the
   others ask Anthropic to keep it in the prompt cache.
5. **Show the songs while they are written.** The card is the input of a tool
   call. `server/lc/cardStream.ts` reads that unfinished JSON and passes on each
   song as soon as it is complete.
6. **Check the card in code.** All eight songs must be filled in. A note must not
   contradict the search result its song cites: the year, the length, the place on
   the album. The title must not be a name the request dictated, because it becomes
   public. A rejected card goes back to the model with the reason. A note or a title
   is sent back at most twice. After that the card is accepted, because a weak note
   is better than no mixtape.
7. **Look up every song on Spotify,** three at a time. First the search result the
   model cited, then results Spotify already returned for that title, then up to
   three new searches. `server/trackMatch.ts` says when a result is the same song.
   A song that can't be confirmed stays on the card, marked.
8. **End once.** The server keeps its own copy of the card and sends one `done`
   with it, or one `error` with a machine-readable `code`
   (`server/failureCode.ts`).

Every search in one request, the model's and the check's, comes out of one
allowance: `REQUEST_SEARCH_BUDGET` in `server/sharedRun.ts`. When the visitor
presses STOP or closes the page, the run is aborted.

**Refine.** The model gets the card and writes the whole card again.
`server/lc/cardDiff.ts` compares the two. Only the rows that really changed are
replaced and looked up. The others stay exactly as the browser sent them. One limit:
the facts in the new notes are not checked the way step 6 checks them.

**Replace one song.** This is a run of its own. Its delivery tool holds one song,
so the model can't touch the other seven (`server/lc/replaceSong.ts`).

**Save.** `POST /api/playlist` makes a public playlist in the Mixtape account. The
request comes from a browser, so its words are not trusted: the front page and
`/m/<id>` show a card only when it matches the server's own copy
(`server/trustedCards.ts`).

## Where state lives

| What | Where | After a redeploy |
| --- | --- | --- |
| Daily limits, the Spotify quota breaker, the last Anthropic failure | memory | start again from zero |
| The model's conversation behind each card | memory (`server/lc/threads.ts`) | gone. The next refine starts a new one from the card |
| The newest log lines | memory (`server/logbook.ts`) | gone. The host keeps its own log |
| Daily counts, the newest runs, the shelf, share pages, the server's own copies of cards, Spotify's answers to recent searches | JSON files in `DATA_DIR` | kept when `DATA_DIR` is a volume |
| Spotify tokens, the usage list | JSON files beside the code | gone. The owner's and the Mixtape account's tokens come back from environment variables |
| Who a visitor is | a signed cookie (`server/session.ts`) | kept while the signing key stays the same |
| The card on screen | the browser tab (`client/src/currentCard.ts`) | kept until the tab closes |
| "Your mixtapes" | the browser (`client/src/recent.ts`) | kept |

A file is written under a temporary name and then renamed, so a crash can't leave
half of one. If the counts, the runs, the shelf, the usage list or the tokens can't be
read, the damaged file is kept under its name plus `.bad`, so the next write doesn't
replace the only copy (`server/jsonFile.ts`, `server/spotify.ts`).

## When something breaks

"Given back" means that the run doesn't count toward the visitor's day. It applies
to failures on our side, twice a day at most. The run still counts toward the limits
for the network and for all guests, because it cost money (`server/runCaps.ts`). The
words the visitor reads are in `client/src/messages.ts`.

| What breaks | What the visitor sees | What the owner sees |
| --- | --- | --- |
| Spotify's daily quota is used up | "Spotify's daily limit for this app is used up." Given back | A line in the log. Until the quota returns, calls to Spotify are refused inside the app, except the one that tells who the owner is. `/healthz` stays green, because waiting is the only fix |
| Spotify answers no search for any of a run's new songs | "Something broke on our side." Not given back | Spotify's own error, in the log |
| Spotify refuses the owner's or the Mixtape account's login | "Mixtape's Spotify account isn't connected — our side." Given back | `/healthz` answers 503 until that login works again |
| Anthropic rejects the key, no longer has the model, or a credit or spend limit is used up | "Mixtape is offline — our side, not yours." Given back | `/healthz` answers 503 until a run succeeds |
| Anthropic is overloaded | "The AI service we use is busy right now — our side, not yours." Given back | The run's cause on `/runs` |
| A model call breaks off before it answers | Nothing, if the second try works. It gets one | A line in the log |
| A run takes longer than `RUN_DEADLINE_MS` | "Timed out". Given back | The run's cause on `/runs` |
| The model never delivers a card that passes the check | "It couldn't finish a card it was happy with." Not given back: a prompt can cause this on purpose | The run's cause on `/runs` |
| A song can't be confirmed on Spotify | The song stays, its row says so, and the playlist leaves it out | How many songs were confirmed, on `/runs` |
| A save fails halfway | What is known about the playlist: none was made, nothing reached their library, one is there, or we can't tell | Spotify's own error, in the log, with a link to an empty playlist if one stayed behind |
| The visitor stops or leaves | The run ends at once and still counts | The run is marked stopped |
| A redeploy in the middle of a run | Nothing, if the run ends within the wait (`server/drain.ts`). Otherwise the connection drops | A cut run is marked interrupted |

Raw error text from Spotify or Anthropic goes to the log and to the owner, never
to a visitor.

## With two processes

The app is built to run as one process. With a second one:

- each would count its own limits and trip its own quota breaker, so the real
  limits would double;
- a refine that reached the other process would start a new conversation. It
  works, but the model no longer knows what it searched before;
- a card made on one and saved through the other would get no share page, because
  each reads the other's copies only when it starts;
- stores kept in one file would overwrite each other's changes.

So the limits, the breaker and the files would have to move to a shared store
first. With the daily limits this app has, one process is enough.
