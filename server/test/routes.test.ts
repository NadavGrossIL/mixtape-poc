// Every route, over HTTP, on the real server.
//
// The other tests in this folder check one rule at a time. This one checks
// that index.ts wires them together: that the cap is asked before the model
// is, that a stranger gets a 401 where the owner gets the page, that STOP
// reaches the paid call. The server runs as its own process (bootServer.ts)
// against a fake Spotify and a scripted model (fakeUpstreams.ts), so nothing
// here costs money or needs a key.

import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { RunRecord } from "../runsBook.ts";
import { signUser } from "../session.ts";
import type { ShareCard, ShareTrack } from "../shares.ts";
import { bootServer, framesOf } from "../test-support/bootServer.ts";
import type { BootedServer, Frame } from "../test-support/bootServer.ts";
import { CATALOG, EMPTY_PLAYLIST_ID, FRIEND_ID, OWNER_ID, PLAYLIST_ID, startFakeUpstreams } from "../test-support/fakeUpstreams.ts";
import type { FakeUpstreams, Turn } from "../test-support/fakeUpstreams.ts";

const session = (id: string) => `mixtape_user=${signUser(id, "test-session-secret")}`;
const OWNER = session(OWNER_ID);
let guests = 0;
// A guest no other test has used: each has its own daily allowance.
const newGuest = () => session(`anon:${String(++guests).padStart(16, "0")}`);

const cookiesOf = (res: Response) => res.headers.getSetCookie();
const cookie = (res: Response, name: string) => cookiesOf(res).find((c) => c.startsWith(`${name}=`))?.split(";")[0];

type Options = { cookie?: string; headers?: Record<string, string>; signal?: AbortSignal };
// Every request has a limit: a run that never ends fails its test instead of
// hanging the gate.
const LIMIT_MS = 10_000;
const client = (base: () => string) => {
  const send = (path: string, { cookie, headers, signal }: Options, init: RequestInit) =>
    fetch(base() + path, {
      redirect: "manual",
      ...init,
      headers: { ...(init.body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...headers },
      signal: AbortSignal.any([AbortSignal.timeout(LIMIT_MS), ...(signal ? [signal] : [])]),
    });
  return {
    get: (path: string, options: Options = {}) => send(path, options, {}),
    post: (path: string, body: unknown, options: Options = {}) =>
      send(path, options, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }),
  };
};

// ── what the scripted model does ─────────────────────────────

const slot = (n: number, note = `a warm turn that keeps the room quiet, part ${"abcdefgh"[n]}`) => {
  const t = CATALOG[n]!;
  return { ref: t.id, artist: t.artist, title: t.title, note };
};
const SLOTS = [0, 1, 2, 3, 4, 5, 6, 7];
const cardOf = (rows: number[], title = "Slow Coffee") => ({
  title,
  vibe: "for a window with rain on it",
  accent: "ember",
  tracks: Object.fromEntries(rows.map((n, i) => [`track${i + 1}`, slot(n)])),
});
const searches = (query = "rainy sunday"): Turn => ({ calls: [{ name: "search_spotify", input: { query } }] });
const delivers = (card: object): Turn => ({ calls: [{ name: "create_mixtape", input: card }] });

const eventsOf = (frames: Frame[]) => frames.map((f) => f.event);
const last = (frames: Frame[]) => frames.at(-1)!;
async function until(what: string, ok: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) assert.fail(`waited ${ms} ms for: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("the public server", () => {
  let up: FakeUpstreams;
  let server: BootedServer;
  const { get, post } = client(() => server.url);

  before(async () => {
    up = await startFakeUpstreams();
    // Room for every test's guests; what one guest may do stays the default.
    server = await bootServer(up.url, { GUEST_TOTAL_DAILY_CAP: "1000", GUEST_IP_DAILY_CAP: "1000" });
  });
  after(async () => {
    await server.stop();
    up.close();
  });

  // Make a card the way a visitor does. Each needs its own title: the server
  // files its copy of a card under it.
  async function make(who: string, title: string, rows = SLOTS, extra: object = {}) {
    up.script(searches(), delivers(cardOf(rows, title)));
    const res = await post("/api/generate/stream", { prompt: "rainy sunday", ...extra }, { cookie: who });
    assert.equal(res.status, 200);
    const frames = framesOf(await res.text());
    assert.equal(last(frames).event, "done", JSON.stringify(last(frames)));
    return { frames, card: last(frames).data.card };
  }
  const uris = (card: any): string[] => card.tracks.map((t: any) => t.spotifyUri);

  // ── every response ─────────────────────────────────────────

  test("every response carries the security headers and no framework name", async () => {
    const res = await get("/api/latest");
    assert.match(res.headers.get("content-security-policy") ?? "", /default-src 'self'.*frame-ancestors 'none'/);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    assert.equal(res.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
    assert.equal(res.headers.get("x-powered-by"), null);
    // plain HTTP: pinning TLS here would lock a developer out of localhost
    assert.equal(res.headers.get("strict-transport-security"), null);
  });

  test("another site cannot drive a state-changing route", async () => {
    for (const path of ["/api/view", "/api/share", "/api/latest/hide", "/api/generate/stream", "/api/adjust/stream", "/api/playlist"]) {
      const res = await post(path, {}, { headers: { origin: "https://evil.example" } });
      assert.equal(res.status, 403, path);
      assert.equal((await res.json()).code, "cross-site", path);
    }
  });

  test("an oversized or broken body is a 400, never a stack trace", async () => {
    const big = await post("/api/generate/stream", { prompt: "x".repeat(40_000) });
    assert.deepEqual([big.status, await big.json()], [400, { error: "That request is too large.", code: "invalid" }]);
    const broken = await post("/api/generate/stream", "{nope");
    assert.deepEqual([broken.status, await broken.json()], [400, { error: "Malformed JSON body.", code: "invalid" }]);
    assert.equal(broken.headers.get("x-content-type-options"), "nosniff");
    const address = await get("/m/%E0%A4%A");
    assert.deepEqual([address.status, await address.text()], [400, "That request could not be read."]);
  });

  test("a field that is not text is refused, not paid for as [object Object]", async () => {
    const guest = newGuest();
    const { card } = await make(guest, "Wrong Types");
    const calls = up.seen.length;
    for (const odd of [{}, ["x"], 7, { toString: null }]) {
      for (const [path, body] of [
        ["/api/generate/stream", { prompt: odd }],
        ["/api/generate/stream", { prompt: "x", seed: { id: odd } }],
        ["/api/generate/stream", { prompt: "x", seed: { id: PLAYLIST_ID, name: odd } }],
        ["/api/adjust/stream", { card, adjustment: odd }],
        ["/api/playlist", { title: odd, uris: uris(card) }],
      ] as const) {
        const res = await post(path, body, { cookie: guest });
        assert.deepEqual([res.status, (await res.json()).code], [400, "invalid"], `${path} ${JSON.stringify(body)}`.slice(0, 90));
      }
    }
    assert.equal(up.seen.length, calls);
  });

  test("an API path that does not exist is a JSON 404, and a missing asset is never the app", async () => {
    for (const path of ["/api/nope", "/auth/nope"]) {
      const res = await get(path);
      assert.deepEqual([res.status, await res.json()], [404, { error: "No such route.", code: "not-found" }], path);
    }
    const gone = await get("/assets/index-OLD.js");
    assert.equal(gone.status, 404);
    assert.doesNotMatch(gone.headers.get("content-type")!, /html/);
  });

  test("what may be cached: a hashed asset for good, an answer about you never", async () => {
    const asset = await get("/assets/index-abc123.js");
    assert.deepEqual([asset.status, asset.headers.get("cache-control")], [200, "public, max-age=31536000, immutable"]);
    assert.equal((await get("/auth/status")).headers.get("cache-control"), "no-store");
    assert.equal((await get("/")).headers.get("cache-control"), "public, max-age=0");
  });

  // ── health and the page view ───────────────────────────────

  test("/healthz: a stranger gets the verdict, the owner gets the readings", async () => {
    const stranger = await get("/healthz");
    assert.deepEqual([stranger.status, await stranger.json()], [200, { ok: true }]);
    const owner = await (await get("/healthz", { cookie: OWNER })).json();
    assert.deepEqual(Object.keys(owner), ["ok", "uptime", "checks", "ip"]);
    assert.equal(owner.checks.hostAccount, true);
    const proxied = await get("/healthz", { cookie: OWNER, headers: { "x-forwarded-for": "203.0.113.7" } });
    assert.equal((await proxied.json()).ip, "203.0.113.7", "the caps count the visitor's address, not the proxy's");
  });

  test("/api/view gives a new browser a guest cookie and leaves a known one alone", async () => {
    const first = await post("/api/view", {});
    assert.equal(first.status, 204);
    const guest = cookie(first, "mixtape_user");
    assert.ok(guest);
    assert.match(cookiesOf(first)[0]!, /HttpOnly; SameSite=Lax; Max-Age=2592000$/);
    const again = await post("/api/view", {}, { cookie: guest });
    assert.deepEqual([again.status, cookiesOf(again)], [204, []]);
    const overTls = await post("/api/view", {}, { headers: { "x-forwarded-proto": "https" } });
    assert.match(cookiesOf(overTls)[0]!, /; Secure$/);
  });

  // ── owner only ─────────────────────────────────────────────

  test("the owner's pages refuse everyone else, and are never cached", async () => {
    for (const path of ["/api/logs", "/api/logs/stream", "/api/metrics", "/api/runs", "/api/usage"]) {
      for (const who of [undefined, newGuest(), session(FRIEND_ID)]) {
        const res = await get(path, { cookie: who });
        assert.deepEqual([res.status, await res.json()], [401, { error: "Owner only." }], path);
        assert.equal(res.headers.get("cache-control"), "no-store", path);
      }
    }
    const hide = await post("/api/latest/hide", { id: PLAYLIST_ID }, { cookie: newGuest() });
    assert.equal(hide.status, 401);
  });

  test("the owner sees the log, the funnel, the runs and who used it", async () => {
    await make(newGuest(), "Seen By The Owner");
    const read = async (path: string) => {
      const res = await get(path, { cookie: OWNER });
      assert.equal(res.status, 200, path);
      return res.json();
    };
    assert.ok((await read("/api/logs")).entries.length > 0);
    assert.ok((await read("/api/metrics")).days.length > 0);
    assert.ok((await read("/api/usage")).users.length > 0);
    // the list of people stays out of the folder that outlives a redeploy
    assert.equal(fs.existsSync(path.join(server.dataDir, ".usage.json")), false);
    const runs = await read("/api/runs");
    assert.deepEqual(await read(`/api/runs?rev=${runs.rev}`).then((r) => r.unchanged ?? null), runs.rev ? true : null);
  });

  test("the log tail sends lines as they happen", async () => {
    const stop = new AbortController();
    const res = await get("/api/logs/stream?since=999999", { cookie: OWNER, signal: stop.signal });
    assert.equal(res.headers.get("cache-control"), "no-store");
    let heard = "";
    const reading = (async () => {
      for await (const chunk of res.body!.pipeThrough(new TextDecoderStream())) heard += chunk;
    })().catch(() => {});
    await post("/api/view", {}, { headers: { origin: "https://live-tail.example" } });
    await until("the refusal to reach the tail", () => heard.includes("live-tail.example"));
    stop.abort();
    await reading;
  });

  // ── connecting a Spotify account ───────────────────────────

  async function startLogin() {
    const login = await get("/auth/login");
    const state = new URL(login.headers.get("location")!).searchParams.get("state")!;
    return { login, state, carrier: cookie(login, "mixtape_oauth")! };
  }
  // The session cookie of someone who has connected their own Spotify.
  async function friend() {
    const { state, carrier } = await startLogin();
    return cookie(await get(`/callback?code=friend&state=${state}`, { cookie: carrier }), "mixtape_user");
  }

  test("login: the round trip signs the browser in as that account", async () => {
    const { login, state, carrier } = await startLogin();
    assert.equal(login.status, 302);
    assert.equal(new URL(login.headers.get("location")!).host, "accounts.spotify.com");

    const back = await get(`/callback?code=friend&state=${state}`, { cookie: carrier });
    assert.deepEqual([back.status, back.headers.get("location")], [302, "http://127.0.0.1:5173"]);
    assert.ok(cookiesOf(back).some((c) => c.startsWith("mixtape_oauth=;") && c.includes("Max-Age=0")), "the carrier is cleared");
    const me = await get("/auth/status", { cookie: cookie(back, "mixtape_user") });
    assert.deepEqual(await me.json(), { loggedIn: true, owner: false, name: "A Friend", jamMode: false });
    // a state is good once
    assert.equal((await get(`/callback?code=friend&state=${state}`, { cookie: carrier })).status, 400);
  });

  test("login: a callback that started in another browser is refused", async () => {
    const { state } = await startLogin();
    assert.equal((await get(`/callback?code=friend&state=${state}`)).status, 400);
    assert.equal((await get("/callback?code=friend&state=made-up", { cookie: "mixtape_oauth=made-up" })).status, 400);
    const denied = await get("/callback?error=<script>alert(1)</script>");
    assert.equal(denied.status, 400);
    assert.match(denied.headers.get("content-type") ?? "", /^text\/plain/);
  });

  test("login: pressing Cancel on Spotify's page brings the visitor back, and ends that login", async () => {
    const { login, state, carrier } = await startLogin();
    const back = await get(`/callback?error=access_denied&state=${state}`, { cookie: carrier });
    assert.deepEqual([back.status, back.headers.get("location")], [302, "http://127.0.0.1:5173"]);
    assert.match(cookiesOf(back).find((c) => c.startsWith("mixtape_oauth="))!, /Max-Age=0/);
    assert.equal((await get(`/callback?code=friend&state=${state}`, { cookie: carrier })).status, 400);
    assert.equal(login.status, 302);
  });

  test("login: when Spotify refuses, the page says what to do, not what Spotify said", async () => {
    for (const query of ["code=nobody", "error=server_error"]) {
      const { state, carrier } = await startLogin();
      const res = await get(`/callback?${query}&state=${state}`, { cookie: carrier });
      assert.ok(res.status >= 400);
      const text = await res.text();
      assert.match(text, /connect again/);
      assert.doesNotMatch(text, /server_error|invalid_grant|logs/);
    }
  });

  test("/auth/status: a guest is nobody, and a redeploy that wiped the owner's login still knows the owner", async () => {
    const status = async (who?: string) => (await get("/auth/status", { cookie: who })).json();
    assert.deepEqual(await status(), { loggedIn: false, owner: false, name: null, jamMode: false });
    assert.deepEqual(await status(OWNER), { loggedIn: false, owner: true, name: null, jamMode: false });
  });

  // ── making a mixtape ───────────────────────────────────────

  test("generate streams the run and ends with eight verified songs", async () => {
    const before = up.to("api.spotify.com").filter((s) => s.path.startsWith("/v1/search")).length;
    const { frames, card } = await make(newGuest(), "Slow Coffee");
    const events = eventsOf(frames);
    assert.equal(events[0], "curating");
    for (const [first, then] of [["round", "search"], ["search", "searched"], ["searched", "track"], ["track", "curated"], ["curated", "resolving"], ["resolved", "done"]]) {
      assert.ok(events.indexOf(first!) < events.indexOf(then!), `${first} before ${then}: ${events}`);
    }
    assert.equal(events.filter((e) => e === "track").length, 8);
    assert.deepEqual(frames.find((f) => f.event === "search")!.data.query, "rainy sunday");
    assert.deepEqual(uris(card), CATALOG.slice(0, 8).map((t) => t.uri));
    assert.equal(last(frames).data.verified, 8);
    assert.equal(last(frames).data.trace.tracks.length, 8);
    // The songs were checked against what the model's own search brought back.
    const after = up.to("api.spotify.com").filter((s) => s.path.startsWith("/v1/search")).length;
    assert.ok(after - before <= 1, "resolution paid for a search it already had");
  });

  test("generate gives a first-time visitor their cookie with the stream", async () => {
    up.script(searches(), delivers(cardOf(SLOTS, "First Visit")));
    const res = await post("/api/generate/stream", { prompt: "rainy sunday" });
    assert.match(res.headers.get("content-type") ?? "", /^text\/event-stream/);
    assert.ok(cookie(res, "mixtape_user"));
    await res.text();
  });

  test("generate refuses a bad request before anything is spent", async () => {
    const calls = up.seen.length;
    const guest = newGuest();
    for (const body of [{}, { prompt: "   " }, { prompt: "x".repeat(2001) }, { seed: { id: "not a playlist" } }, { prompt: "x", mode: "jam" }]) {
      const res = await post("/api/generate/stream", body, { cookie: guest });
      assert.deepEqual([res.status, (await res.json()).code], [400, "invalid"], JSON.stringify(body).slice(0, 60));
    }
    assert.equal(up.seen.length, calls);
  });

  test("generate: a guest's third mixtape of the day is refused before the model is asked", async () => {
    const guest = newGuest();
    await make(guest, "Cap One");
    await make(guest, "Cap Two");
    const calls = up.to("api.anthropic.com").length;
    const third = await post("/api/generate/stream", { prompt: "one more" }, { cookie: guest });
    assert.equal(third.status, 429);
    const refusal = await third.json();
    assert.equal(refusal.code, "cap-mixtape");
    assert.match(refusal.error, /that’s your 2 new mixtapes for today/);
    assert.equal(up.to("api.anthropic.com").length, calls);
  });

  test("generate from a pasted playlist reads it first and tells the model what is on it", async () => {
    up.script(searches(), delivers(cardOf(SLOTS, "Road Again")));
    const link = "https://open.spotify.com/playlist/6SeedPlaylist000000001?si=abc";
    const res = await post("/api/generate/stream", { seed: { id: link } }, { cookie: newGuest() });
    const frames = framesOf(await res.text());
    assert.deepEqual(frames.slice(0, 2), [
      { event: "seeding", data: { name: "Road songs" } },
      { event: "seeded", data: { count: 3, total: 3 } },
    ]);
    assert.deepEqual(last(frames).data.card.seed, { id: "6SeedPlaylist000000001", name: "Road songs" });
    assert.match(up.to("api.anthropic.com").at(-2)!.body, /Artist 3/);
    const readBy = () => up.to("api.spotify.com").findLast((s) => /^\/v1\/playlists\/[^/]+\/items/.test(s.path))!.auth;
    assert.equal(readBy(), "Bearer access:host-refresh");
    // a connected friend's own playlist may be private: only their token opens it
    up.script(searches(), delivers(cardOf(SLOTS, "My Own Road")));
    await (await post("/api/generate/stream", { seed: { id: link } }, { cookie: await friend() })).text();
    assert.equal(readBy(), "Bearer access:friend-refresh");
  });

  test("generate from an empty playlist says so, and never asks the model", async () => {
    const calls = up.to("api.anthropic.com").length;
    const res = await post("/api/generate/stream", { prompt: "like this", seed: { id: EMPTY_PLAYLIST_ID } }, { cookie: newGuest() });
    const { event, data } = last(framesOf(await res.text()));
    assert.deepEqual([event, data.code, data.phase], ["error", "seed-unreadable", "seed"]);
    assert.equal(up.to("api.anthropic.com").length, calls);
  });

  test("a login that Spotify refuses while it reads the playlist is ours to mend only when it is ours", async () => {
    up.failSpotify("/playlists/", 401);
    try {
      for (const [who, code] of [[newGuest(), "spotify-auth"], [await friend(), "seed-unreadable"]] as const) {
        const { data } = last(framesOf(await (await post("/api/generate/stream", { seed: { id: PLAYLIST_ID } }, { cookie: who })).text()));
        assert.equal(data.code, code);
      }
    } finally {
      up.healSpotify();
    }
  });

  test("a run that fails on nobody's outage is still one of today's", async () => {
    const guest = newGuest();
    up.script({ status: 400, message: "messages: something this server got wrong" });
    const failed = last(framesOf(await (await post("/api/generate/stream", { prompt: "rainy sunday" }, { cookie: guest })).text()));
    assert.deepEqual([failed.event, failed.data.code, failed.data.message], ["error", "failed", "Generation failed."]);
    assert.equal("refunded" in failed.data, false);
    await make(guest, "The One That Is Left");
    assert.equal((await post("/api/generate/stream", { prompt: "one more" }, { cookie: guest })).status, 429);
  });

  test("a dead Anthropic key: the visitor is told it is our side, and /healthz goes red until a run works", async () => {
    const guest = newGuest();
    up.script({ status: 401, message: "invalid x-api-key" });
    const failed = framesOf(await (await post("/api/generate/stream", { prompt: "rainy sunday" }, { cookie: guest })).text());
    const { event, data } = last(failed);
    assert.equal(event, "error");
    assert.deepEqual([data.code, data.phase, data.outage, data.refunded], ["curator-offline", "curate", true, true]);
    assert.equal("detail" in data, false, "a stranger is not owed the upstream message");
    assert.equal((await get("/healthz")).status, 503);

    up.script({ status: 401, message: "invalid x-api-key" });
    const owners = framesOf(await (await post("/api/generate/stream", { prompt: "rainy sunday" }, { cookie: OWNER })).text());
    assert.match(last(owners).data.detail, /invalid x-api-key/);

    // refunded: the guest still has both of today's mixtapes
    await make(guest, "After The Outage");
    await make(guest, "And Another");
    assert.equal((await get("/healthz")).status, 200);
  });

  test("STOP: hanging up ends the paid model call, on a new mixtape and on a refine", async () => {
    const guest = newGuest();
    const { card } = await make(guest, "Before The Stop");
    const runs: [string, object][] = [
      ["generate", { prompt: "rainy sunday" }],
      ["adjust", { card, adjustment: "warmer" }],
    ];
    for (const [route, body] of runs) {
      let answer = (_: { calls: [] }) => {};
      up.script({ hold: new Promise((resolve) => (answer = resolve)) });
      const cut = up.modelCallsCut();
      const calls = up.to("api.anthropic.com").length;
      const stop = new AbortController();
      const run = post(`/api/${route}/stream`, body, { cookie: guest, signal: stop.signal });
      await until("the model to be asked", () => up.to("api.anthropic.com").length > calls);
      stop.abort();
      await run.then((res) => res.text()).catch(() => {});
      await until("the model call to be cut", () => up.modelCallsCut() > cut);
      answer({ calls: [] });
      await until("the run to end quietly", () => server.log().includes(`[${route}/stream] client disconnected — stopped`));
    }
  });

  test("STOP while the starting playlist is read: the run ends before Spotify answers", async () => {
    const id = "6StopPlaylist000000001";
    const ended = () => server.log().split("[generate/stream] client disconnected — stopped").length;
    for (const read of [`/playlists/${id}/items`, `/playlists/${id}`]) {
      let answer = () => {};
      up.holdSpotify(read, new Promise<void>((resolve) => (answer = resolve)));
      const [calls, before] = [up.to("api.spotify.com").length, ended()];
      const stop = new AbortController();
      const run = post("/api/generate/stream", { seed: { id } }, { cookie: newGuest(), signal: stop.signal });
      await until("Spotify to be asked", () => up.to("api.spotify.com").slice(calls).some((s) => s.path.startsWith(`/v1${read}`)));
      stop.abort();
      await run.then((res) => res.text()).catch(() => {});
      await until("the run to end", () => ended() > before);
      answer();
    }
  });

  // ── changing one ───────────────────────────────────────────

  test("a refine changes the rows the model changed and keeps the rest byte for byte", async () => {
    const guest = newGuest();
    const { card } = await make(guest, "Before The Refine");
    up.script(delivers(cardOf([0, 1, 8, 3, 4, 5, 6, 7], "Before The Refine")));
    const res = await post("/api/adjust/stream", { card, adjustment: "something warmer third" }, { cookie: guest });
    const frames = framesOf(await res.text());
    assert.equal(frames[0]!.event, "adjusting");
    assert.deepEqual(frames.filter((f) => f.event === "change").map((f) => f.data.index), [2]);
    assert.equal(frames.find((f) => f.event === "adjusted")!.data.count, 1);
    const next = last(frames).data.card;
    assert.equal(next.tracks[2].spotifyUri, CATALOG[8]!.uri);
    for (const i of [0, 1, 3, 4, 5, 6, 7]) assert.deepEqual(next.tracks[i], card.tracks[i]);

    // Saved, its share page shows the refined card, from this server's own copy.
    await post("/api/playlist", { title: next.title, vibe: next.vibe, uris: uris(next), card: next }, { cookie: guest });
    const { mixtape } = await (await get(`/api/mixtape/${PLAYLIST_ID}`)).json();
    assert.deepEqual(mixtape.tracks.map((t: any) => t.title), next.tracks.map((t: any) => t.title));
  });

  test("a guest's third refine is refused, and the song button still works", async () => {
    const guest = newGuest();
    let { card } = await make(guest, "Refined Twice");
    for (const row of [8, 9]) {
      up.script(delivers(cardOf([row, 1, 2, 3, 4, 5, 6, 7], "Refined Twice")));
      const res = await post("/api/adjust/stream", { card, adjustment: "a new opener" }, { cookie: guest });
      card = last(framesOf(await res.text())).data.card;
    }
    const calls = up.to("api.anthropic.com").length;
    const third = await post("/api/adjust/stream", { card, adjustment: "once more" }, { cookie: guest });
    const refusal = await third.json();
    assert.deepEqual([third.status, refusal.code], [429, "cap-refine"]);
    assert.match(refusal.error, /you can still replace a song/);
    assert.equal(up.to("api.anthropic.com").length, calls);
    up.script({ calls: [{ name: "replace_track", input: slot(8) }] });
    const replace = await post("/api/adjust/stream", { card, adjustment: "Replace track 5", kind: "replace", position: 4 }, { cookie: guest });
    assert.equal(last(framesOf(await replace.text())).event, "done");
  });

  test("a failed refine says whose side it was on, and only the owner sees the upstream message", async () => {
    const { card } = await make(newGuest(), "Refine That Fails");
    for (const who of [newGuest(), OWNER]) {
      up.script({ status: 400, message: "Your credit balance is too low" });
      const res = await post("/api/adjust/stream", { card, adjustment: "warmer" }, { cookie: who });
      const { event, data } = last(framesOf(await res.text()));
      assert.deepEqual([event, data.code, data.outage, data.refunded], ["error", "curator-offline", true, true]);
      assert.equal("detail" in data, who === OWNER);
    }
    await make(newGuest(), "Back Again"); // clears the outage for the tests below
  });

  test("a replace puts one song in the row that was asked for", async () => {
    const guest = newGuest();
    const { card } = await make(guest, "Before The Replace");
    up.script({ calls: [{ name: "replace_track", input: slot(9) }] });
    const res = await post("/api/adjust/stream", { card, adjustment: "Replace track 5", kind: "replace", position: 4 }, { cookie: guest });
    const frames = framesOf(await res.text());
    assert.equal(last(frames).event, "done", JSON.stringify(last(frames)));
    const next = last(frames).data.card;
    assert.deepEqual(next.tracks.map((t: any) => t.spotifyUri), [0, 1, 2, 3, 9, 5, 6, 7].map((n) => CATALOG[n]!.uri));
  });

  test("the owner sees what each kind of run used: a new mixtape, a refine, a replaced song", async () => {
    const guest = newGuest();
    const { card } = await make(guest, "What It Cost");
    const change = async (turn: Turn, body: object) => {
      up.script(turn);
      const res = await post("/api/adjust/stream", { card, ...body }, { cookie: guest });
      assert.equal(last(framesOf(await res.text())).event, "done");
    };
    await change(delivers(cardOf([8, 1, 2, 3, 4, 5, 6, 7], "What It Cost")), { adjustment: "a cheaper opener" });
    await change({ calls: [{ name: "replace_track", input: slot(9) }] }, { adjustment: "Replace track 5", kind: "replace", position: 4 });
    const { recent } = await (await get("/api/runs", { cookie: OWNER })).json();
    // newest first; the scripted model reports 100 tokens in and 50 out per answer
    assert.deepEqual(recent.slice(0, 3).map((r: RunRecord) => [r.prompt, r.tokensIn, r.tokensOut, r.cost]), [
      ["Replace track 5", 100, 50, 0.0007],
      ["a cheaper opener", 100, 50, 0.0007],
      ["rainy sunday", 200, 100, 0.0014],
    ]);
  });

  test("adjust refuses a bad request before anything is spent", async () => {
    const guest = newGuest();
    const { card } = await make(guest, "Refused Changes");
    const calls = up.seen.length;
    const bad = [
      { card },
      { adjustment: "warmer" },
      { card: { ...card, tracks: "eight" }, adjustment: "warmer" },
      { card: { ...card, tracks: [] }, adjustment: "warmer" },
      { card: { ...card, tracks: Array(51).fill({ ...card.tracks[0], note: "" }) }, adjustment: "warmer" },
      { card, adjustment: "x".repeat(2001) },
      { card, adjustment: "replace", kind: "replace", position: 8 },
      { card: { ...card, mode: "jam" }, adjustment: "warmer" }, // jam mode is off here
    ];
    for (const body of bad) {
      const res = await post("/api/adjust/stream", body, { cookie: guest });
      assert.deepEqual([res.status, (await res.json()).code], [400, "invalid"]);
    }
    assert.equal(up.seen.length, calls);
  });

  // ── saving it ──────────────────────────────────────────────

  test("save: public, on the host account, on the shelf, with a share page", async () => {
    const guest = newGuest();
    const { card } = await make(guest, "Pressed & Shared");
    const res = await post("/api/playlist", { title: card.title, vibe: card.vibe, uris: uris(card), card }, { cookie: guest });
    assert.deepEqual(await res.json(), {
      playlistUrl: `https://open.spotify.com/playlist/${PLAYLIST_ID}`,
      playlistId: PLAYLIST_ID,
      saved: false,
    });
    const created = up.to("api.spotify.com").findLast((s) => s.path === "/v1/me/playlists")!;
    assert.equal(created.auth, "Bearer access:host-refresh");
    assert.equal(JSON.parse(created.body).public, true);
    assert.doesNotMatch(created.body, /rainy sunday/, "the prompt never goes on a public playlist");

    const shelf = await (await get("/api/latest")).json();
    assert.ok(shelf.mixtapes.some((m: any) => m.id === PLAYLIST_ID && m.title === card.title));
    const { mixtape } = await (await get(`/api/mixtape/${PLAYLIST_ID}`)).json();
    assert.equal(mixtape.tracks.length, 8);
    const page = await (await get(`/m/${PLAYLIST_ID}`)).text();
    assert.match(page, /<title>[^<]*Pressed &amp; Shared/);

    // moderation takes both down
    const hidden = await (await post("/api/latest/hide", { id: PLAYLIST_ID }, { cookie: OWNER })).json();
    assert.equal(hidden.hidden, true);
    assert.equal((await get(`/api/mixtape/${PLAYLIST_ID}`)).status, 404);
    assert.equal((await get(`/m/${PLAYLIST_ID}`)).status, 404);
  });

  test("save: a card this server never made is saved but never listed", async () => {
    const res = await post("/api/playlist", { title: "Buy My Coin", vibe: "spam", uris: [CATALOG[0]!.uri] }, { cookie: newGuest() });
    assert.equal(res.status, 200);
    assert.doesNotMatch(await (await get("/api/latest")).text(), /Buy My Coin/);
  });

  test("save, streamed: the two real steps, then the link", async () => {
    const res = await post(
      "/api/playlist",
      { title: "Streamed", uris: [CATALOG[0]!.uri] },
      { cookie: newGuest(), headers: { accept: "text/event-stream" } }
    );
    assert.deepEqual(eventsOf(framesOf(await res.text())), ["creating", "adding", "done"]);
  });

  test("save: a connected friend gets it in their own library too", async () => {
    const who = await friend();
    const res = await post("/api/playlist", { title: "For A Friend", uris: [CATALOG[0]!.uri] }, { cookie: who });
    assert.equal((await res.json()).saved, true);
    const follow = up.to("api.spotify.com").findLast((s) => s.method === "PUT")!;
    assert.deepEqual([follow.path, follow.auth], [`/v1/playlists/${PLAYLIST_ID}/followers`, "Bearer access:friend-refresh"]);
    const { playlists } = await (await get("/api/playlists", { cookie: who })).json();
    assert.equal(playlists[0].name, "Road songs");
    assert.equal((await get("/api/playlists", { cookie: newGuest() })).status, 401);
  });

  test("save: songs that cannot be added leave no empty playlist behind", async () => {
    up.failSpotify(`/playlists/${PLAYLIST_ID}/items`, 500, "upstream detail");
    try {
      const res = await post("/api/playlist", { title: "Half Way", uris: [CATALOG[0]!.uri] }, { cookie: newGuest() });
      const body = await res.json();
      assert.deepEqual([res.status, body.code, body.playlist], [500, "save-failed", "discarded"]);
      assert.doesNotMatch(JSON.stringify(body), /upstream detail/);
      assert.equal(up.to("api.spotify.com").at(-1)!.method, "DELETE");
    } finally {
      up.healSpotify();
    }
  });

  test("save refuses anything that is not a list of Spotify tracks, and has its own daily cap", async () => {
    const guest = newGuest();
    for (const body of [{}, { title: "x" }, { title: "x", uris: ["spotify:episode:1"] }, { uris: [CATALOG[0]!.uri] }]) {
      assert.equal((await post("/api/playlist", body, { cookie: guest })).status, 400);
    }
    const save = () => post("/api/playlist", { title: "Again", uris: [CATALOG[0]!.uri] }, { cookie: guest });
    for (let i = 0; i < 12; i++) assert.equal((await save()).status, 200, `save ${i + 1}`);
    const refused = await save();
    assert.deepEqual([refused.status, (await refused.json()).code], [429, "cap-save"]);
  });

  // ── what is left ───────────────────────────────────────────

  test("a mixtape nobody made is a 404, and any other path is the app", async () => {
    assert.equal((await get("/api/mixtape/nope")).status, 404);
    assert.equal((await get("/m/nope")).status, 404);
    const app = await get("/runs");
    assert.equal(app.status, 200);
    assert.match(await app.text(), /<div id="root">/);
  });

  // Last: it ends the server.
  test("a redeploy lets a run and a save that have started finish", async () => {
    const { card } = await make(newGuest(), "Saved On The Way Out");
    let added = () => {};
    up.holdSpotify(`/playlists/${PLAYLIST_ID}/items`, new Promise<void>((resolve) => (added = resolve)));
    const adding = () => up.to("api.spotify.com").filter((s) => s.method === "POST" && s.path.endsWith("/items")).length;
    const before = adding();
    const save = post("/api/playlist", { title: card.title, vibe: card.vibe, uris: uris(card) }, { cookie: newGuest() });
    // a visitor who closed the page: their playlist exists by now, still empty
    const closed = new AbortController();
    const left = post("/api/playlist", { title: "Left Early", uris: uris(card) }, { cookie: newGuest(), signal: closed.signal });
    await until("both saves to reach Spotify", () => adding() === before + 2);
    closed.abort();
    await assert.rejects(left);
    // the owner's open log tail never ends, so it must not be waited for
    const tail = await get("/api/logs/stream", { cookie: OWNER });
    let answer = (_: { calls: { name: string; input: unknown }[] }) => {};
    up.script({ hold: new Promise((resolve) => (answer = resolve)) });
    const calls = up.to("api.anthropic.com").length;
    const run = post("/api/generate/stream", { prompt: "rainy sunday" }, { cookie: newGuest() }).then((res) => res.text());
    await until("the model to be asked", () => up.to("api.anthropic.com").length > calls);
    server.signal("SIGTERM");
    await until("the drain to start", () => server.log().includes("SIGTERM — draining 3 open request(s)"));
    await assert.rejects(get("/healthz"), "no new visitors while draining");
    answer({ calls: [{ name: "create_mixtape", input: cardOf(SLOTS, "Last Orders") }] });
    assert.equal(last(framesOf(await run)).event, "done");
    added();
    assert.equal((await (await save).json()).playlistId, PLAYLIST_ID);
    assert.equal(await Promise.race([server.exited, new Promise((resolve) => setTimeout(resolve, LIMIT_MS, "still running").unref())]), 143);
    await tail.text().catch(() => {}); // cut off by the exit
  });
});

describe("invite only (APP_SECRET), with a jam invite", () => {
  let up: FakeUpstreams;
  let server: BootedServer;
  const { get, post } = client(() => server.url);
  const KEY = "the shared door code "; // the space came along when it was pasted
  const JAM = "a jam invite of sixteen or more";

  before(async () => {
    up = await startFakeUpstreams();
    server = await bootServer(up.url, { APP_SECRET: KEY, JAM_INVITE: JAM });
  });
  after(async () => {
    await server.stop();
    up.close();
  });

  const enter = async () => cookie(await get(`/?key=${encodeURIComponent(KEY)}`), "mixtape_gate")!;
  // The cookies of a browser that has opened the jam invite too.
  async function jamBrowser() {
    const gate = await enter();
    return `${gate}; ${cookie(await get(`/?jam=${encodeURIComponent(JAM)}`, { cookie: gate }), "mixtape_jam")}`;
  }
  async function runFor(who: string, path: string, body: object) {
    const end = last(framesOf(await (await post(path, body, { cookie: who })).text()));
    assert.equal(end.event, "done", JSON.stringify(end));
    return end.data.card;
  }
  const makeSet = (who: string, title: string) => {
    up.script(searches(), delivers(cardOf(SLOTS, title)));
    return runFor(who, "/api/generate/stream", { prompt: "easy songs", mode: "jam" });
  };
  const share = (who: string, card: ShareCard) =>
    post("/api/share", { title: card.title, vibe: card.vibe, uris: card.tracks.map((t) => t.spotifyUri), card }, { cookie: who });

  test("nothing opens without the key except the health check", async () => {
    const page = await get("/");
    assert.equal(page.status, 401);
    assert.match(await page.text(), /<form method="post" action="\/gate"/);
    for (const res of [
      await post("/api/generate/stream", { prompt: "hello" }),
      await post("/api/view", {}),
      await get("/api/latest"),
      await get("/auth/login"),
    ]) {
      assert.deepEqual([res.status, (await res.json()).code], [401, "locked"], res.url);
    }
    assert.equal((await get("/healthz")).status, 200);
    assert.equal((await get("/healthz/")).status, 200);
  });

  test("the key typed into the form lets a browser in", async () => {
    const res = await post("/gate", `secret=${encodeURIComponent(KEY)}`, { headers: { "Content-Type": "application/x-www-form-urlencoded" } });
    assert.deepEqual([res.status, res.headers.get("location")], [302, "/"]);
    assert.equal((await get("/", { cookie: cookie(res, "mixtape_gate") })).status, 200);
  });

  test("the invite link lets a browser in and hides the key", async () => {
    const res = await get(`/runs?key=${encodeURIComponent(KEY)}`);
    assert.deepEqual([res.status, res.headers.get("location")], [302, "/runs"]);
    const gate = cookie(res, "mixtape_gate")!;
    assert.doesNotMatch(gate, /shared/);
    assert.equal((await get("/", { cookie: gate })).status, 200);
    // the rest of the address stays, and a second tap on the link hides the key too
    const kept = await get(`/m/abc?key=${encodeURIComponent(KEY)}&from=dana`, { cookie: gate });
    assert.deepEqual([kept.status, kept.headers.get("location")], [302, "/m/abc?from=dana"]);
    // never a way off the site. A browser reads a leading "/\\" as "//" too, and
    // fetch would tidy it, so this one is sent raw.
    for (const path of ["//evil.example/x", "/\\evil.example/x"]) {
      const location = await new Promise((resolve, reject) => {
        http.get(server.url, { path: `${path}?key=${encodeURIComponent(KEY)}` }, (res) => {
          res.resume();
          resolve(res.headers.location);
        }).on("error", reject);
      });
      assert.equal(location, "/evil.example/x", path);
    }
  });

  test("the jam invite turns jam mode on for that browser only, and a set can be shared without saving", async () => {
    const gate = await enter();
    const status = async (cookies: string) => (await (await get("/auth/status", { cookie: cookies })).json()).jamMode;
    assert.equal(await status(gate), false);
    const wrong = await get("/?jam=not-the-invite", { cookie: gate });
    assert.deepEqual([wrong.headers.get("location"), cookie(wrong, "mixtape_jam")], ["/", undefined]);
    const invited = await get(`/?jam=${encodeURIComponent(JAM)}`, { cookie: gate });
    assert.deepEqual([invited.status, invited.headers.get("location")], [302, "/"]);
    const jam = `${gate}; ${cookie(invited, "mixtape_jam")}`;
    assert.equal(await status(jam), true);

    up.script(searches(), delivers(cardOf(SLOTS, "Three Chord Night")));
    const res = await post("/api/generate/stream", { prompt: "easy songs", mode: "jam" }, { cookie: jam });
    const { card } = last(framesOf(await res.text())).data;
    assert.equal(card.mode, "jam");
    const uris = card.tracks.map((t: any) => t.spotifyUri);
    const shared = await (await post("/api/share", { title: card.title, vibe: card.vibe, uris }, { cookie: jam })).json();
    assert.match(shared.id, /^[A-Za-z0-9_-]{23}$/);
    const { mixtape } = await (await get(`/api/mixtape/${shared.id}`, { cookie: gate })).json();
    assert.deepEqual([mixtape.title, mixtape.url], ["Three Chord Night", null]);
    // words the curator never wrote get no page
    const forged = await post("/api/share", { title: "Buy My Coin", vibe: "spam", uris }, { cookie: jam });
    assert.equal(forged.status, 404);
  });

  test("a changed set is shared in the curator's words, never the browser's", async () => {
    const jam = await jamBrowser();
    const set = await makeSet(jam, "First Round");
    up.script(delivers(cardOf([8, 1, 2, 3, 4, 5, 6, 7], "Second Round")));
    const renamed = await runFor(jam, "/api/adjust/stream", { card: set, adjustment: "a new opener and a new name" });
    // characters the lookup ignores, so the server still knows the card
    const altered = { ...renamed, vibe: `${renamed.vibe}\u202E<` };
    up.script({ calls: [{ name: "replace_track", input: slot(9) }] });
    const swapped = await runFor(jam, "/api/adjust/stream", { card: altered, adjustment: "Replace track 2", kind: "replace", position: 1 });
    const { id } = await (await share(jam, swapped)).json();
    const { mixtape } = await (await get(`/api/mixtape/${id}`, { cookie: jam })).json();
    assert.deepEqual([mixtape.title, mixtape.vibe], ["Second Round", set.vibe]);
    assert.deepEqual(mixtape.tracks.slice(0, 3).map((t: ShareTrack) => t.spotifyUri), [8, 9, 2].map((n) => CATALOG[n]!.uri));
  });

  test("sharing a set: a page that can't be saved is an error, and one the owner took down stays down", async () => {
    const jam = await jamBrowser();
    const owner = `${jam}; ${OWNER}`;
    const errors = async () => (await (await get("/api/metrics", { cookie: owner })).json()).totals.errors;
    const set = await makeSet(jam, "Taken Down");
    const folder = path.join(server.dataDir, "shares");
    fs.rmSync(folder, { recursive: true, force: true });
    fs.writeFileSync(folder, "a file where the folder should be");
    const before = await errors();
    const failed = await share(jam, set);
    assert.deepEqual([failed.status, (await failed.json()).code], [500, "share-failed"]);
    assert.equal(await errors(), before + 1);
    fs.rmSync(folder);

    const { id } = await (await share(jam, set)).json();
    assert.equal((await get(`/api/mixtape/${id}`, { cookie: jam })).status, 200);
    assert.equal((await post("/api/latest/hide", { id }, { cookie: owner })).status, 200);
    assert.equal((await get(`/api/mixtape/${id}`, { cookie: jam })).status, 404);
    const again = await share(jam, set);
    assert.deepEqual([again.status, (await again.json()).error], [404, "This set can't be shared — make it again."]);
  });

  test("guessing a key gets slow, at every door", async () => {
    const gate = await enter();
    const doors: [status: number, guess: (from: Record<string, string>) => Promise<Response>][] = [
      [401, (from) => post("/gate", "secret=wrong", { headers: { ...from, "Content-Type": "application/x-www-form-urlencoded" } })],
      [401, (from) => post("/gate", { secret: { toString: null } }, { headers: from })],
      [401, (from) => get("/?key=wrong", { headers: from })],
      [302, (from) => get("/?jam=wrong", { headers: from, cookie: gate })],
    ];
    for (const [i, [status, guess]] of doors.entries()) {
      const from = { "x-forwarded-for": `203.0.113.${i + 1}` }; // each address has its own three
      for (let n = 0; n < 3; n++) assert.equal((await guess(from)).status, status, `door ${i + 1}`);
      const slowed = await guess(from);
      assert.equal(slowed.status, 429, `door ${i + 1}`);
      assert.ok(Number(slowed.headers.get("retry-after")) >= 1);
    }
  });
});

test("a deployed host that lost its owner token locks the owner's pages, and says it is unwell", async () => {
  const up = await startFakeUpstreams();
  const server = await bootServer(up.url, { DEPLOYED: "1", SPOTIFY_REFRESH_TOKEN: "" });
  const { get } = client(() => server.url);
  try {
    for (const path of ["/api/logs", "/api/metrics", "/api/runs", "/api/usage"]) assert.equal((await get(path)).status, 401, path);
    const health = await get("/healthz");
    assert.deepEqual([health.status, await health.json()], [503, { ok: false }]);
  } finally {
    await server.stop();
    up.close();
  }
});

test("a revoked owner token: a visit asks Spotify nothing, and the first run that needs it says whose side it is on", async () => {
  const up = await startFakeUpstreams();
  const server = await bootServer(up.url, { DEPLOYED: "1", SPOTIFY_REFRESH_TOKEN: "revoked-refresh" });
  const { get, post } = client(() => server.url);
  try {
    assert.equal((await get("/healthz")).status, 200, "nobody has tried it yet");
    assert.equal((await get("/api/logs", { cookie: newGuest() })).status, 401);
    assert.equal(up.seen.length, 0);

    up.script(searches());
    const { event, data } = last(framesOf(await (await post("/api/generate/stream", { prompt: "rainy sunday" }, { cookie: newGuest() })).text()));
    assert.deepEqual([event, data.code, data.refunded], ["error", "spotify-auth", true]);
    assert.equal((await get("/healthz")).status, 503);
  } finally {
    await server.stop();
    up.close();
  }
});

describe("when Spotify is in trouble", () => {
  let up: FakeUpstreams;
  let server: BootedServer;
  const { get, post } = client(() => server.url);

  before(async () => {
    up = await startFakeUpstreams();
    // one run a day for all guests together, so four saves
    server = await bootServer(up.url, { GUEST_TOTAL_DAILY_CAP: "1" });
  });
  after(async () => {
    await server.stop();
    up.close();
  });

  test("saves that left nothing behind count for the visitor who made them, not for everyone", async () => {
    const save = (who: string) => post("/api/playlist", { title: "Again", uris: [CATALOG[0]!.uri] }, { cookie: who });
    const stubborn = newGuest();
    up.failSpotify("/me/playlists", 503);
    for (let i = 0; i < 12; i++) assert.equal((await save(stubborn)).status, 500, `save ${i + 1}`);
    assert.equal((await save(stubborn)).status, 429);
    up.healSpotify();
    assert.equal((await save(newGuest())).status, 200);
    // a playlist that was made and then removed again does count
    up.failSpotify(`/playlists/${PLAYLIST_ID}/items`, 500);
    for (let i = 0; i < 2; i++) assert.equal((await save(newGuest())).status, 500);
    up.healSpotify();
    // so does a request that Spotify never answered: nobody knows if there is a playlist
    up.failSpotify("/me/playlists", 0);
    const unsure = await save(newGuest());
    assert.deepEqual([unsure.status, await unsure.json()], [500, { error: "Saving the playlist failed.", code: "save-failed" }]);
    up.healSpotify();
    assert.equal((await save(newGuest())).status, 429);
  });

  // Last: from here on the server makes no more calls to Spotify.
  test("the daily quota runs out while the songs are checked: the run is given back, and the owner can read why", async () => {
    let answer = (_: { calls: { name: string; input: unknown }[] }) => {};
    up.script(searches(), { hold: new Promise((resolve) => (answer = resolve)) });
    const run = post("/api/generate/stream", { prompt: "rainy sunday" }, { cookie: newGuest() }).then((res) => res.text());
    await until("the model to be asked for the card", () => up.to("api.anthropic.com").length === 2);
    up.failSpotify("/search", 429, JSON.stringify({ error: { status: 429, reason: "QUOTA_EXCEEDED" } }), { "retry-after": "80000" });
    const card = cardOf(SLOTS);
    card.tracks.track8 = { ...slot(7), ref: "", artist: "Somebody New", title: "Not Searched Yet" };
    answer({ calls: [{ name: "create_mixtape", input: card }] });
    const { event, data } = last(framesOf(await run));
    assert.deepEqual([event, data.code, data.refunded], ["error", "quota", true]);
    assert.equal((await get("/api/logs", { cookie: OWNER })).status, 200);
  });
});

describe("mock runs (MOCK_RUNS=1)", () => {
  test("the whole screen can be clicked through with no key, no model and no Spotify", async () => {
    const up = await startFakeUpstreams();
    const server = await bootServer(up.url, {
      MOCK_RUNS: "1", MOCK_SPEED: "50", ANTHROPIC_API_KEY: "", SPOTIFY_REFRESH_TOKEN: "", SPOTIFY_HOST_REFRESH_TOKEN: "",
    });
    const { get, post } = client(() => server.url);
    try {
      const made = framesOf(await (await post("/api/generate/stream", { prompt: "rainy sunday" })).text());
      assert.equal(last(made).event, "done");
      const { card } = last(made).data;
      const refined = framesOf(await (await post("/api/adjust/stream", { card, adjustment: "warmer" })).text());
      assert.equal(last(refined).event, "done");
      const saved = await (await post("/api/playlist", { title: card.title, uris: card.tracks.map((t: any) => t.spotifyUri) })).json();
      assert.match(saved.playlistId, /^mock/);
      // a fresh local clone has no owner and nobody's data: its pages are open
      assert.equal((await get("/api/logs")).status, 200);
      assert.equal(up.seen.length, 0);
    } finally {
      await server.stop();
      up.close();
    }
  });
});
