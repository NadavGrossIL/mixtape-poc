// Loaded into the server under test with `node --import`, before index.ts.
//
// Every request the server sends out — Spotify's API and login, Anthropic's —
// goes through the global fetch. This points all of them at the fake upstream
// the test runs (fakeUpstreams.ts), keeping the original host in the path:
//   https://api.spotify.com/v1/me → <FAKE_UPSTREAM>/api.spotify.com/v1/me
// There is no fallback: a host the fake does not know answers 599, so a test
// can never reach the real thing.

const base = process.env.FAKE_UPSTREAM;
if (!base) throw new Error("rerouteFetch.ts needs FAKE_UPSTREAM");
const realFetch = globalThis.fetch;

globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const target = new URL(`/${url.host}${url.pathname}${url.search}`, base);
  return realFetch(input instanceof Request ? new Request(target, input) : target, init);
};
