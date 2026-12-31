# Playbook — add a server route and its test

Routes live in `server/routes/`, one file per group, and are mounted in
`server/app.ts`. The logic is a pure module with its own unit
test (ADR 0003); the route gets a case in `server/test/routes.test.ts`, which
runs the real server over HTTP against a fake Spotify and a scripted model.
Free tier unless the route touches identity, caps or tokens — then
`session.ts` / `caps.ts` / `runCaps.ts` / `spotify.ts` are ask-tier.

1. **Put the logic in a pure module**, `server/<name>.ts`, parameterized
   so it needs no server, keys or clock — `caps.ts` and `session.ts` are
   the models.
2. **Write its test** at `server/test/<name>.test.ts` with `node:test` +
   `node:assert`; start the file with a one-line comment saying what
   property it guards (every existing test file does).
3. **Add the route** to the file for its group in `server/routes/`, with its
   full path spelled out (`server/test/principlesDocs.test.ts` reads it). A
   new file is mounted in `server/app.ts`, above `clientRoutes`, which answers
   every path left. A POST that changes anything takes `sameOriginOnly` right
   after its path. Pick the identity helper (`server/http/identity.ts`):
   - `callerIdentity(req, res)` — guests welcome; call it **before** any
     streaming headers go out (it may set a cookie).
   - `requireSpotifyUser(req, res)` — 401 without a token; `if (!user) return`.
   - `await requireOwner(req, res)` — logs/usage-style, owner only.
   A curator run goes through `streamRun` in `routes/runs.ts`: it checks and
   counts the daily cap, opens the stream and reports a failure. Anything else
   that spends needs a cap of its own, as a save has (`pressCaps.ts`).
   Streaming: `server/http/sse.ts`. Errors: a generic line to the client,
   detail to `console.*` (it lands in the in-app logbook).
4. **Client side**: relative URL under `/api/`, `/auth/` or `/callback` —
   those are what `client/vite.config.ts` proxies; a new prefix needs an
   entry there and must stay same-origin (no CORS, ever).

## Verify

```sh
cd server && node --test test/<name>.test.ts   # just yours
cd server && node --test test/routes.test.ts   # every route, over HTTP (4 s)
cd server && npm test                          # all tests + selftest
npm run typecheck                              # server tsc
cd server && npm run dev && curl -s http://127.0.0.1:8888/api/<route>
```

A route that changes the SSE event vocabulary changes an implicit contract
with `App.tsx`'s `readSSE` handlers — grep for the event name on both sides.
