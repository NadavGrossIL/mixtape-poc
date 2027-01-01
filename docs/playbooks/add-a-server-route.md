# Playbook — add a server route and its test

A route is thin and its logic is a pure module (ADR 0003). The module gets a
unit test; the route gets a case in `server/test/routes.test.ts`, which runs
the real server over HTTP against a fake Spotify and a scripted model. Free
tier, unless the route touches identity, caps or tokens: `session.ts`,
`caps.ts`, `runCaps.ts` and `spotify.ts` are ask-tier.

1. **Put the logic in a pure module**, `server/<name>.ts`, parameterized
   so it needs no server, keys or clock — `caps.ts` and `session.ts` are
   the models.
2. **Write its test** at `server/test/<name>.test.ts` with `node:test` +
   `node:assert`; start the file with a one-line comment saying what
   property it guards (every existing test file does).
3. **Add the route** to the file for its group in `server/routes/`, with its
   full path spelled out (`server/test/principlesDocs.test.ts` reads it). A
   new file is mounted in `server/app.ts`, above the 404 for `/api`.
   - An async handler goes inside `asyncRoute`: Express 4 ignores the promise,
     so a throw would leave the visitor waiting forever.
   - A POST that changes anything takes `sameOriginOnly` right after its path.
   - Read text with `textField` and a card with `WireCardSchema`, before
     anything is counted or spent.
   - Pick the identity helper (`server/http/identity.ts`):
     `callerIdentity(req, res)` welcomes guests, and may set a cookie, so call
     it before any streaming headers go out; `requireSpotifyUser(req, res)`
     sends the 401 itself (`if (!user) return`); `await requireOwner(req, res)`
     is for the owner's pages (`if (!(await requireOwner(req, res))) return`).
   - A curator run goes through `streamRun` in `routes/runs.ts`: it checks and
     counts the daily cap, opens the stream and reports a failure. Anything
     else that spends needs a cap of its own, as a save has (`pressCaps.ts`).
   - Errors: a generic line and a `code` to the client, detail to `console.*`
     (it lands in the in-app logbook).
4. **Add its case to `routes.test.ts`**: the answer, who is refused, and what
   must not have been called (`up.seen`).
5. **A route a stranger can call** also goes on the list in
   `principlesDocs.test.ts`. That is the moment to reread `docs/security.md`:
   what does it cost, whose data does it show, which cap covers it?
6. **Client side**: relative URL under `/api/`, `/auth/` or `/callback` —
   those are what `client/vite.config.ts` proxies; a new prefix needs an
   entry there and must stay same-origin (no CORS, ever).

## Verify

From the repo root, in this order: your own test; every route, over HTTP; all tests
and the evals selftest; the server's types.

```sh
(cd server && node --test test/<name>.test.ts)
(cd server && node --test test/routes.test.ts)
npm --prefix server test
npm run typecheck
```

To try it by hand, run `cd server && npm run dev` in one terminal and
`curl -s http://127.0.0.1:8888/api/<route>` in another.

A route that changes the SSE event vocabulary changes an implicit contract
with the client: every stream is read by `readSSE` (`client/src/sse.ts`), used
by `useGeneration`, `useRefine` and `useSave`. Grep for the event name on both
sides.
