// spotify.ts on the wire: what it sends, and what it makes of each answer.
//
// fetch is a stub, and the module runs from a temporary copy: the saved logins
// (.tokens.json) live beside the code, so a refresh in place would write over
// the developer's own.

import "../test-support/noNetwork.ts";
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { makeSearchBudget } from "../searchBudget.ts";

const SERVER = path.join(import.meta.dirname, "..");
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "mixtape-spotify-"));
test.after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

Object.assign(process.env, {
  SPOTIFY_CLIENT_ID: "client",
  SPOTIFY_CLIENT_SECRET: "secret",
  SPOTIFY_REDIRECT_URI: "https://mixtape.test/callback",
  SPOTIFY_REFRESH_TOKEN: "owner-login",
  SPOTIFY_HOST_REFRESH_TOKEN: "host-login",
});

// ── the module ───────────────────────────────────────────────

type Login = { refresh_token: string; access_token: string | null; expires_at: number };
// a login that needs a refresh first, and one that does not
const stale = (who: string): Login => ({ refresh_token: `${who}-login`, access_token: null, expires_at: 0 });
const ready = (who: string): Login => ({ refresh_token: `${who}-login`, access_token: `${who}-access`, expires_at: Date.now() + 3_600_000 });

// A copy of its own: a closed breaker, these saved logins, an empty cache.
async function freshSpotify(logins?: Record<string, Login>, dataDir?: string) {
  const dir = fs.mkdtempSync(path.join(ROOT, "copy-"));
  for (const name of fs.readdirSync(SERVER)) {
    if (name.endsWith(".ts")) fs.copyFileSync(path.join(SERVER, name), path.join(dir, name));
  }
  const loginFile = path.join(dir, ".tokens.json");
  if (logins) fs.writeFileSync(loginFile, JSON.stringify({ users: logins }));
  const spotify: typeof import("../spotify.ts") = await import(pathToFileURL(path.join(dir, "spotify.ts")).href);
  // Set after the import on purpose: where the cache goes is decided when it is
  // first used.
  process.env.DATA_DIR = dataDir ?? fs.mkdtempSync(path.join(dir, "data-"));
  // The module writes its cache when the process ends; here the test says when.
  const exit = process.listeners("exit").at(-1)!;
  process.off("exit", exit);
  process.off("SIGINT", process.listeners("SIGINT").at(-1)!);
  return {
    spotify,
    dir,
    loginFile,
    saved: (): Record<string, Login> => JSON.parse(fs.readFileSync(loginFile, "utf8")).users,
    exit: () => exit(0),
  };
}

// ── Spotify's side ───────────────────────────────────────────

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });
const granted = (form: URLSearchParams) => json({ access_token: `${form.get("refresh_token")}-access`, expires_in: 3600 });
const refused = () => json({ error: "invalid_grant", error_description: "Refresh token revoked" }, 400);
const found = (...titles: string[]) =>
  json({ tracks: { items: titles.map((name) => ({ name, uri: `spotify:track:${name}`, artists: [{ name: "Adele" }] })) } });
const quotaGone = () => json({ error: { status: 429, reason: "QUOTA_EXCEEDED" } }, 429, { "retry-after": "69785" });
const never = () => new Promise<Response>(() => {});

type Sent = { to: "login" | "api"; method: string; path: string; auth: string; body: string };
type Answers = { login?: (form: URLSearchParams) => Response; api?: (sent: Sent) => Response | Promise<Response> };

// Every request the module sends, in order. One that the test does not answer
// is an error, and so is the thirtieth: that is a retry that never ends.
function answer(t: TestContext, { login = granted, api }: Answers): Sent[] {
  const sent: Sent[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const request: Sent = {
      to: url.host === "accounts.spotify.com" ? "login" : "api",
      method: init.method ?? "GET",
      path: url.pathname,
      auth: new Headers(init.headers).get("authorization") ?? "",
      body: String(init.body ?? ""),
    };
    sent.push(request);
    if (sent.length >= 30) throw new Error("thirty requests: a retry never ends");
    if (request.to === "api" && (url.host !== "api.spotify.com" || !api)) throw new Error(`no answer for ${request.method} ${url}`);
    const { signal } = init;
    signal?.throwIfAborted();
    const aborted = new Promise<never>((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason)));
    return Promise.race([aborted, request.to === "login" ? login(new URLSearchParams(request.body)) : api!(request)]);
  });
  return sent;
}

const count = (sent: Sent[], to: Sent["to"]) => sent.filter((s) => s.to === to).length;
const HELLO = { artist: "Adele", title: "Hello" };
const SONGS = [HELLO, { artist: "Adele", title: "Skyfall" }, { artist: "Adele", title: "Someone Like You" }];

// ── a login Spotify refuses ──────────────────────────────────

test("a refused login ends the run as a login problem, not as songs that do not exist", async (t) => {
  const { spotify } = await freshSpotify();
  const sent = answer(t, { login: refused });
  const budget = makeSearchBudget(24);
  await assert.rejects(spotify.resolveTracks(SONGS, 1, undefined, undefined, budget), { status: 401 });
  assert.deepEqual([sent.length, budget.spent()], [1, 1]);
});

test("only a refusal is a login problem: Spotify being down is not", async (t) => {
  const { spotify } = await freshSpotify();
  let says = refused;
  answer(t, { login: () => says() });
  const statusOf = async (login: () => Response) => {
    says = login;
    const err: unknown = await spotify.searchCatalog("hello").catch((e: unknown) => e);
    assert.ok(err instanceof Error);
    return ["status" in err ? err.status : undefined, spotify.loginRefused()];
  };
  assert.deepEqual(await statusOf(() => json({ error: "server_error" }, 503)), [undefined, false]);
  assert.deepEqual(await statusOf(() => { throw new TypeError("fetch failed"); }), [undefined, false]);
  assert.deepEqual(await statusOf(() => json({ error: "invalid_client" }, 401)), [401, true]);
});

test("a refused login of the owner or the host is remembered until it works again, a friend's never", async (t) => {
  const { spotify } = await freshSpotify({ owner: stale("owner"), host: stale("host"), friend: stale("friend") });
  const dead = new Set(["owner-login", "host-login", "friend-login"]);
  answer(t, {
    login: (form) => (dead.has(form.get("refresh_token")!) ? refused() : granted(form)),
    api: () => json({ items: [] }),
  });
  const asks = (user: string) => assert.rejects(spotify.listPlaylists(user), { status: 401 });
  await asks("friend");
  assert.equal(spotify.loginRefused(), false);
  await asks("owner");
  assert.equal(spotify.loginRefused(), true);
  await asks("host");
  dead.delete("owner-login");
  await spotify.listPlaylists("owner");
  assert.equal(spotify.loginRefused(), true, "the host's is still refused");
  dead.delete("host-login");
  await spotify.listPlaylists("host");
  assert.equal(spotify.loginRefused(), false);
});

test("a new login in the environment is used when Spotify refuses the saved one", async (t) => {
  const { spotify, saved } = await freshSpotify({ owner: stale("old") });
  const tried: (string | null)[] = [];
  answer(t, {
    login: (form) => {
      tried.push(form.get("refresh_token"));
      return tried.at(-1) === "owner-login" ? granted(form) : refused();
    },
    api: () => found(),
  });
  await spotify.searchCatalog("hello");
  assert.deepEqual(tried, ["old-login", "owner-login"]);
  assert.equal(saved().owner!.refresh_token, "owner-login");
  assert.equal(spotify.loginRefused(), false);
});

// ── access tokens ────────────────────────────────────────────

test("calls made at once share one refresh", async (t) => {
  const { spotify } = await freshSpotify();
  const sent = answer(t, { api: () => found() });
  await Promise.all(["one", "two", "three"].map((q) => spotify.searchCatalog(q)));
  assert.deepEqual([count(sent, "login"), count(sent, "api")], [1, 3]);
});

test("a refresh keeps the login Spotify sends with it, or the one it has when none comes", async (t) => {
  const { spotify, saved } = await freshSpotify({ owner: stale("owner"), host: stale("host") });
  answer(t, {
    login: (form) => (form.get("refresh_token") === "host-login" ? json({ access_token: "a", refresh_token: "rotated", expires_in: 3600 }) : granted(form)),
    api: () => json({ items: [] }),
  });
  await spotify.listPlaylists("owner");
  await spotify.listPlaylists("host");
  assert.deepEqual([saved().owner!.refresh_token, saved().host!.refresh_token], ["owner-login", "rotated"]);
});

test("an access token Spotify no longer takes is renewed, and the call sent once more", async (t) => {
  const { spotify } = await freshSpotify({ owner: ready("owner") });
  const sent = answer(t, { api: ({ auth }) => (auth === "Bearer owner-access" ? json({}, 401) : found("Hello")) });
  assert.equal((await spotify.searchCatalog("hello")).length, 1);
  assert.deepEqual(sent.map((s) => s.to), ["api", "login", "api"]);
});

test("a call refused with a new token too is an error, not a loop", async (t) => {
  const { spotify } = await freshSpotify({ owner: ready("owner") });
  const sent = answer(t, { api: () => json({}, 401) });
  await assert.rejects(spotify.searchCatalog("hello"), { status: 401 });
  assert.equal(count(sent, "api"), 2);
});

// ── the file the logins are in ───────────────────────────────

test("a login that cannot be written to disk works all the same, until one can be", async (t) => {
  const { spotify, loginFile, saved } = await freshSpotify();
  const inTheWay = `${loginFile}.tmp`;
  fs.mkdirSync(inTheWay); // a folder where the file should go: every write fails
  const warn = t.mock.method(console, "warn", () => {});
  let logins = 0;
  let expired = "";
  answer(t, {
    login: () => json({ access_token: `access-${++logins}`, expires_in: 3600 }),
    api: ({ auth }) => (auth === expired ? json({}, 401) : found()),
  });
  await spotify.searchCatalog("one");
  await spotify.searchCatalog("two");
  assert.deepEqual([logins, warn.mock.callCount()], [1, 1]);

  fs.rmdirSync(inTheWay);
  expired = "Bearer access-1";
  await spotify.searchCatalog("three");
  await spotify.searchCatalog("four");
  assert.deepEqual([logins, saved().owner!.access_token], [2, "access-2"]);
});

test("saved logins that cannot be read are kept aside, not written over", async (t) => {
  const { spotify, loginFile, saved } = await freshSpotify();
  const damaged = '{"users":{"friend":{"refresh_token":"friend-lo';
  fs.writeFileSync(loginFile, damaged);
  answer(t, { api: () => found() });
  await spotify.searchCatalog("hello");
  assert.equal(fs.readFileSync(`${loginFile}.bad`, "utf8"), damaged);
  assert.deepEqual(Object.keys(saved()), ["owner"]);
});

// ── 429, the two kinds ───────────────────────────────────────

test("a rate limit is waited out and the call sent once more", async (t) => {
  const { spotify } = await freshSpotify({ owner: ready("owner") });
  t.mock.method(Math, "random", () => 0); // no jitter: the wait is one second
  let calls = 0;
  answer(t, { api: () => (++calls === 1 ? json({}, 429, { "retry-after": "1" }) : found("Hello")) });
  const started = Date.now();
  assert.equal((await spotify.searchCatalog("hello")).length, 1);
  assert.ok(Date.now() - started >= 990);
  assert.equal(calls, 2);
});

test("a second rate limit in a row is an error, and not the daily quota", async (t) => {
  const { spotify } = await freshSpotify({ owner: ready("owner") });
  t.mock.method(Math, "random", () => 0);
  const sent = answer(t, { api: () => json({}, 429) });
  await assert.rejects(spotify.searchCatalog("hello"), (err: { status?: number; quotaExceeded?: boolean }) => {
    assert.deepEqual([err.status, err.quotaExceeded], [429, undefined]);
    return true;
  });
  assert.equal(count(sent, "api"), 2);
});

test("a used-up daily quota is never retried, and stops every later call on this machine", async (t) => {
  const { spotify } = await freshSpotify({ owner: ready("owner"), friend: ready("friend") });
  const sent = answer(t, { api: quotaGone });
  await assert.rejects(spotify.searchCatalog("hello"), { status: 429, quotaExceeded: true });
  await assert.rejects(spotify.searchCatalog("skyfall"), { quotaExceeded: true });
  await assert.rejects(spotify.listPlaylists("friend"), { quotaExceeded: true });
  await assert.rejects(spotify.createPlaylist(PLAYLIST), { quotaExceeded: true });
  assert.equal(sent.length, 1);
});

test("the owner is still recognised once the quota is used up: that is when they need their pages", async (t) => {
  const { spotify } = await freshSpotify({ owner: ready("owner") });
  answer(t, { api: (sent) => (sent.path === "/v1/me" ? json({ id: "the-owner" }) : quotaGone()) });
  await assert.rejects(spotify.searchCatalog("hello"), { quotaExceeded: true });
  assert.equal(await spotify.getOwnerId(), "the-owner");
});

test("a refused question about the owner doesn't change how long the other calls wait", async (t) => {
  const { spotify } = await freshSpotify({ owner: ready("owner") });
  answer(t, { api: (sent) => (sent.path === "/v1/me" ? json({ error: { reason: "QUOTA_EXCEEDED" } }, 429) : quotaGone()) });
  await assert.rejects(spotify.searchCatalog("hello"), { quotaExceeded: true });
  assert.equal(await spotify.getOwnerId(), null);
  await assert.rejects(spotify.searchCatalog("skyfall"), /for about 19\.4h/);
});

// ── what the check makes of an answer ────────────────────────

test("a hole in Spotify's list is skipped, not an error for every run that reads it", async (t) => {
  const { spotify } = await freshSpotify({ owner: ready("owner") });
  const list = { tracks: { items: [null, {}, { name: "Hello", uri: "spotify:track:Hello", artists: [{ name: "Adele" }] }] } };
  answer(t, { api: () => json(list) });
  assert.deepEqual((await spotify.resolveTracks([HELLO])).map((r) => r.spotifyUri), ["spotify:track:Hello"]);
});

test("a near miss from an earlier search doesn't stop the search for the right song", async (t) => {
  const { spotify } = await freshSpotify({ owner: ready("owner") });
  const by = (artist: string) => ({ tracks: { items: [{ name: "Hello", uri: `spotify:track:${artist}`, artists: [{ name: artist }] }] } });
  const lists = [by("Nina Simone Trio"), by("Nina Hagen")];
  const sent = answer(t, { api: () => json(lists.shift()) });
  await spotify.searchCatalog("hello");
  assert.deepEqual((await spotify.resolveTracks([{ artist: "Nina Hagen", title: "Hello" }])).map((r) => r.spotifyUri), ["spotify:track:Nina Hagen"]);
  assert.equal(sent.length, 2);
});

test("Spotify answers no search at all: the run fails, it never says the songs don't exist", async (t) => {
  const { spotify } = await freshSpotify({ owner: ready("owner") });
  answer(t, { api: () => json({}, 503) });
  await assert.rejects(spotify.resolveTracks(SONGS), { status: 503 });
});

test("one answer is enough to say that a song was not found, whatever fails after it", async (t) => {
  const { spotify } = await freshSpotify({ owner: ready("owner") });
  let asked = 0;
  answer(t, { api: () => (++asked === 1 ? json({ tracks: { items: [] } }) : json({}, 503)) });
  assert.deepEqual((await spotify.resolveTracks(SONGS, 1)).map((r) => r.resolved), SONGS.map(() => false));
});

// ── an answer that never comes, or breaks off ────────────────

// AbortSignal.timeout, with the clock in the test's hands.
function timeLimits(t: TestContext) {
  const limits: { ms: number; pass: () => void }[] = [];
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    const clock = new AbortController();
    limits.push({ ms, pass: () => clock.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError")) });
    return clock.signal;
  });
  return limits;
}

test("a read gives up after ten seconds, and so does a login", { timeout: 5000 }, async (t) => {
  const { spotify } = await freshSpotify();
  const limits = timeLimits(t);
  let asked = () => {};
  const reached = new Promise<void>((resolve) => (asked = resolve));
  answer(t, { api: () => (asked(), never()) });
  const search = spotify.searchCatalog("hello");
  await reached;
  assert.deepEqual(limits.map((l) => l.ms), [10_000, 10_000]);
  limits.at(-1)!.pass();
  await assert.rejects(search, { name: "TimeoutError" });
});

test("a search that timed out leaves its song unfound and the run goes on", { timeout: 5000 }, async (t) => {
  const { spotify } = await freshSpotify({ owner: ready("owner") });
  answer(t, { api: () => found("Skyfall") });
  await spotify.searchCatalog("skyfall");
  t.mock.restoreAll();
  t.mock.method(AbortSignal, "timeout", () => AbortSignal.abort(new DOMException("timeout", "TimeoutError")));
  answer(t, { api: never });
  const visitor = new AbortController();
  assert.deepEqual((await spotify.resolveTracks(SONGS.slice(0, 2), 1, undefined, visitor.signal)).map((r) => r.resolved), [false, true]);
});

test("a visitor who leaves: the search in flight is cut and no other is sent", { timeout: 5000 }, async (t) => {
  const { spotify } = await freshSpotify({ owner: ready("owner") });
  const visitor = new AbortController();
  const sent = answer(t, { api: () => (visitor.abort(), never()) });
  await assert.rejects(spotify.resolveTracks(SONGS, 1, undefined, visitor.signal), { name: "AbortError" });
  assert.equal(sent.length, 1);
});

test("a visitor who leaves during a rate-limit wait ends the wait", { timeout: 5000 }, async (t) => {
  const { spotify } = await freshSpotify({ owner: ready("owner") });
  const visitor = new AbortController();
  const sent = answer(t, {
    api: () => {
      setTimeout(() => visitor.abort(), 50);
      return json({}, 429, { "retry-after": "30" });
    },
  });
  await assert.rejects(spotify.resolveTracks(SONGS, 1, undefined, visitor.signal), { name: "AbortError" });
  assert.equal(sent.length, 1);
});

test("a visitor who leaves while their seed playlist is read", { timeout: 5000 }, async (t) => {
  const { spotify } = await freshSpotify({ owner: ready("owner") });
  for (const read of [spotify.getPlaylistMeta, spotify.getSeedTracks]) {
    const visitor = new AbortController();
    answer(t, { api: () => (visitor.abort(), never()) });
    await assert.rejects(read("a-playlist", "owner", visitor.signal), { name: "AbortError" });
    t.mock.restoreAll();
  }
});

test("an answer that breaks off is an error, never an empty result to remember", async (t) => {
  const { spotify } = await freshSpotify({ owner: ready("owner") });
  answer(t, { api: () => new Response(new ReadableStream({ start: (body) => body.error(new TypeError("terminated")) })) });
  await assert.rejects(spotify.searchCatalog("hello"), /terminated/);
  assert.equal(spotify.isSearchCached("hello"), false);
});

// ── the search cache on disk ─────────────────────────────────

test("the search cache is kept in DATA_DIR and read back from there", async (t) => {
  const first = await freshSpotify({ owner: ready("owner") });
  answer(t, { api: () => found("Hello") });
  await first.spotify.searchCatalog("hello");
  first.exit(); // before the five seconds a write waits for more searches
  assert.equal(fs.existsSync(path.join(first.dir, ".search-cache.json")), false, "nothing beside the code");
  const next = await freshSpotify(undefined, process.env.DATA_DIR);
  assert.equal(next.spotify.isSearchCached("hello"), true);
});

test("a process that searched for nothing leaves the cache on disk alone", async () => {
  const { spotify, exit } = await freshSpotify();
  assert.equal(spotify.isSearchCached("hello"), false); // the cache is loaded now
  const file = path.join(process.env.DATA_DIR!, ".search-cache.json");
  fs.writeFileSync(file, "what another process wrote since");
  exit();
  assert.equal(fs.readFileSync(file, "utf8"), "what another process wrote since");
});

// ── saving a playlist ────────────────────────────────────────

const PLAYLIST = { name: "Rainy Drive", description: "Made with Mixtape.", uris: ["spotify:track:Hello"], isPublic: true };
const created = () => json({ id: "PL1", external_urls: { spotify: "https://open.spotify.com/playlist/PL1" } }, 201);
const steps = (sent: Sent[]) => sent.map((s) => `${s.method} ${s.path}`);

test("saving creates the playlist, then adds the songs, in the account it is for", async (t) => {
  const { spotify } = await freshSpotify({ owner: ready("owner"), host: ready("host") });
  const limits = timeLimits(t);
  const sent = answer(t, { api: ({ path }) => (path === "/v1/me/playlists" ? created() : json({ snapshot_id: "s" }, 201)) });
  const announced: string[] = [];
  const playlist = await spotify.createPlaylist(PLAYLIST, (step) => announced.push(step), "host");
  assert.deepEqual(playlist, { id: "PL1", url: "https://open.spotify.com/playlist/PL1" });
  assert.deepEqual(announced, ["creating", "adding"]);
  assert.deepEqual(steps(sent), ["POST /v1/me/playlists", "POST /v1/playlists/PL1/items"]);
  assert.deepEqual(sent.map((s) => JSON.parse(s.body)), [
    { name: "Rainy Drive", description: "Made with Mixtape.", public: true },
    { uris: ["spotify:track:Hello"] },
  ]);
  assert.deepEqual(sent.map((s) => s.auth), ["Bearer host-access", "Bearer host-access"]);
  // longer than a read: a create that was given up on may have worked
  assert.deepEqual(limits.map((l) => l.ms), [30_000, 30_000]);
});

test("songs that cannot be added: the empty playlist is removed, and the first error is the one thrown", async (t) => {
  const { spotify } = await freshSpotify({ owner: ready("owner") });
  const log = t.mock.method(console, "error", () => {});
  const sent = answer(t, {
    api: ({ method, path }) =>
      path === "/v1/me/playlists" ? created() : method === "DELETE" ? new Response("") : json({ error: "no songs today" }, 502),
  });
  await assert.rejects(spotify.createPlaylist(PLAYLIST), { status: 502 });
  assert.deepEqual(steps(sent), ["POST /v1/me/playlists", "POST /v1/playlists/PL1/items", "DELETE /v1/playlists/PL1/followers"]);
  assert.equal(log.mock.callCount(), 0, "nothing is left to remove by hand");
});

test("an empty playlist that could not be removed is in the log, with its link, for the owner to remove", async (t) => {
  const { spotify } = await freshSpotify({ owner: ready("owner") });
  const log = t.mock.method(console, "error", () => {});
  // The quota runs out between the two steps, so the clean-up is held back too.
  const sent = answer(t, { api: ({ path }) => (path === "/v1/me/playlists" ? created() : quotaGone()) });
  await assert.rejects(spotify.createPlaylist(PLAYLIST), { quotaExceeded: true });
  assert.deepEqual(steps(sent), ["POST /v1/me/playlists", "POST /v1/playlists/PL1/items"]);
  assert.match(String(log.mock.calls.at(-1)?.arguments[0]), /remove it by hand: https:\/\/open\.spotify\.com\/playlist\/PL1 /);
});

// ── connecting an account ────────────────────────────────────

test("a login starts at Spotify with our address to come back to, and the state to check", async () => {
  const { spotify } = await freshSpotify();
  const url = new URL(spotify.authorizeUrl("the-state"));
  assert.equal(url.origin + url.pathname, "https://accounts.spotify.com/authorize");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    client_id: "client",
    response_type: "code",
    redirect_uri: "https://mixtape.test/callback",
    scope: "playlist-modify-private playlist-modify-public playlist-read-private playlist-read-collaborative",
    state: "the-state",
  });
});

test("the code from a login is exchanged for a saved login, under the account it belongs to", async (t) => {
  const { spotify, saved, loginFile } = await freshSpotify({ owner: ready("owner") });
  const limits = timeLimits(t);
  const sent = answer(t, {
    login: () => json({ access_token: "new-access", refresh_token: "new-login", expires_in: 3600 }),
    api: () => json({ id: "friend", display_name: "A Friend" }),
  });
  assert.deepEqual(await spotify.exchangeCode("the-code"), { userId: "friend", displayName: "A Friend" });
  const [exchange, me] = sent;
  assert.deepEqual(Object.fromEntries(new URLSearchParams(exchange!.body)), {
    grant_type: "authorization_code",
    code: "the-code",
    redirect_uri: "https://mixtape.test/callback",
  });
  assert.equal(exchange!.auth, `Basic ${Buffer.from("client:secret").toString("base64")}`);
  assert.deepEqual([me!.path, me!.auth], ["/v1/me", "Bearer new-access"]);
  assert.deepEqual(limits.map((l) => l.ms), [10_000, 10_000]);
  assert.deepEqual(Object.keys(saved()), ["owner", "friend"]);
  assert.equal(saved().friend!.refresh_token, "new-login");
  assert.equal(fs.statSync(loginFile).mode & 0o777, 0o600, "nobody else on the machine can read it");
  assert.equal(spotify.isLoggedIn("friend"), true);
});
