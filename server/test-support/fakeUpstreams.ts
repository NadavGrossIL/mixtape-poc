// Spotify and Anthropic, as far as this server can tell — one local HTTP
// server that answers for all three hosts (rerouteFetch.ts sends them here).
//
// Spotify is a small fixed catalog and two accounts. Anthropic is a script: a
// test queues what the model does on each call. Every request is recorded, so
// a test can also say what was NOT sent.

import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export const OWNER_ID = "owner-account";
export const FRIEND_ID = "friend-account";
// 22 characters, like real ones
export const PLAYLIST_ID = "7PressedPlaylist000001";
export const EMPTY_PLAYLIST_ID = "6EmptyPlaylist00000001";

// The accounts behind each access token this fake hands out.
const ACCOUNTS: Record<string, { id: string; display_name: string }> = {
  "access:owner-refresh": { id: OWNER_ID, display_name: "The Owner" },
  "access:host-refresh": { id: "host-account", display_name: "Mixtape" },
  "access:friend-refresh": { id: FRIEND_ID, display_name: "A Friend" },
};

// Ten records: a card's eight, and two more for a refine. Ids are 22 characters
// like Spotify's.
export const CATALOG = Array.from({ length: 10 }, (_, i) => ({
  id: `Track${String(i + 1).padStart(17, "0")}`,
  artist: `Artist ${i + 1}`,
  title: `Song number ${i + 1}`,
  uri: `spotify:track:Track${String(i + 1).padStart(17, "0")}`,
}));

const spotifyTrack = (t: (typeof CATALOG)[number]) => ({
  id: t.id,
  uri: t.uri,
  name: t.title,
  artists: [{ name: t.artist }],
  external_urls: { spotify: `https://open.spotify.com/track/${t.id}` },
  duration_ms: 200_000,
  track_number: 1,
  album: { name: "An Album", release_date: "1994-05-01", total_tracks: 10, images: [{ url: "https://i.scdn.co/image/a" }] },
});

export type ToolCall = { name: string; input: unknown };
// What the model does on one call: use tools, fail with an HTTP status, or
// hold the answer until the test lets go.
export type Turn =
  | { calls: ToolCall[] }
  | { status: number; message?: string }
  | { hold: Promise<{ calls: ToolCall[] }> };

export type Seen = { host: string; method: string; path: string; body: string; auth: string };

const frame = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

// One assistant message made of tool calls, in Anthropic's streaming format.
// Ids are never reused: LangGraph treats a message with a known id as an edit
// of the old one, and the run falls apart.
let ids = 0;
function streamToolCalls(res: ServerResponse, calls: ToolCall[]) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.write(
    frame("message_start", {
      message: {
        id: `msg_${++ids}`, type: "message", role: "assistant", model: "test-model", content: [],
        stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 1 },
      },
    })
  );
  calls.forEach((call, index) => {
    res.write(frame("content_block_start", { index, content_block: { type: "tool_use", id: `toolu_${++ids}`, name: call.name, input: {} } }));
    // in pieces, the way it really arrives: the route streams tracks as they are written
    const json = JSON.stringify(call.input);
    for (let i = 0; i < json.length; i += 200) {
      res.write(frame("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: json.slice(i, i + 200) } }));
    }
    res.write(frame("content_block_stop", { index }));
  });
  res.write(frame("message_delta", { delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 50 } }));
  res.end(frame("message_stop", {}));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let text = "";
    req.on("data", (chunk) => (text += chunk));
    req.on("end", () => resolve(text));
  });
}

export async function startFakeUpstreams() {
  const seen: Seen[] = [];
  const turns: Turn[] = [];
  // Set by a test to make one Spotify path fail: path prefix → answer. Status 0
  // hangs up without one.
  const spotifyFails = new Map<string, { status: number; body?: string; headers?: Record<string, string> }>();
  // Set by a test to make one Spotify path wait: path prefix → what it waits for.
  const spotifyHolds = new Map<string, Promise<unknown>>();
  let modelCallsCut = 0; // model requests the server hung up on before an answer

  function spotify(req: IncomingMessage, res: ServerResponse, url: URL, auth: string) {
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(body === undefined ? "" : JSON.stringify(body));
    };
    const path = url.pathname.replace(/^\/api\.spotify\.com\/v1/, "");
    for (const [prefix, fail] of spotifyFails) {
      if (path.startsWith(prefix)) {
        if (fail.status === 0) return void res.destroy();
        res.writeHead(fail.status, { "Content-Type": "application/json", ...fail.headers });
        return res.end(fail.body ?? "{}");
      }
    }
    const account = ACCOUNTS[auth.replace("Bearer ", "")];
    if (!account) return json(401, { error: { status: 401, message: "bad token" } });
    if (path === "/me") return json(200, account);
    if (path === "/search") return json(200, { tracks: { items: CATALOG.map(spotifyTrack) } });
    if (path === "/me/playlists" && req.method === "GET") {
      return json(200, { items: [{ id: "6SeedPlaylist000000001", name: "Road songs", owner: { id: account.id }, items: { total: 3 }, images: [] }], next: null });
    }
    if (path === "/me/playlists" && req.method === "POST") {
      return json(201, { id: PLAYLIST_ID, external_urls: { spotify: `https://open.spotify.com/playlist/${PLAYLIST_ID}` } });
    }
    if (/^\/playlists\/[^/]+$/.test(path)) return json(200, { name: "Road songs", items: { total: 3 } });
    if (/^\/playlists\/[^/]+\/items$/.test(path)) {
      if (req.method === "POST") return json(201, { snapshot_id: "s" });
      if (path.includes(EMPTY_PLAYLIST_ID)) return json(200, { total: 0, next: null, items: [] });
      return json(200, { total: 3, next: null, items: CATALOG.slice(0, 3).map((t) => ({ item: spotifyTrack(t) })) });
    }
    if (/^\/playlists\/[^/]+\/followers$/.test(path)) return json(200, undefined);
    return json(404, { error: { status: 404, message: `the fake has no ${req.method} ${path}` } });
  }

  function login(res: ServerResponse, body: string) {
    const form = new URLSearchParams(body);
    const refresh = form.get("grant_type") === "authorization_code" ? `${form.get("code")}-refresh` : form.get("refresh_token");
    // what a revoked or mistyped token gets
    if (!(`access:${refresh}` in ACCOUNTS)) {
      res.writeHead(400, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: "invalid_grant", error_description: "Refresh token revoked" }));
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ access_token: `access:${refresh}`, refresh_token: refresh, expires_in: 3600 }));
  }

  async function model(res: ServerResponse) {
    const turn = turns.shift();
    if (!turn) {
      res.writeHead(400, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "the test queued no more model turns" } }));
    }
    if ("status" in turn) {
      // x-should-retry: the SDK would otherwise wait and try three more times
      res.writeHead(turn.status, { "Content-Type": "application/json", "x-should-retry": "false" });
      return res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: turn.message ?? "no" } }));
    }
    if ("hold" in turn) {
      let open = true;
      res.on("close", () => {
        if (open) modelCallsCut++;
      });
      const { calls } = await turn.hold;
      open = false;
      if (!res.destroyed) streamToolCalls(res, calls);
      return;
    }
    streamToolCalls(res, turn.calls);
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://fake");
    const host = url.pathname.split("/")[1] ?? "";
    const body = await readBody(req);
    const auth = String(req.headers.authorization ?? "");
    seen.push({ host, method: req.method ?? "", path: url.pathname.slice(host.length + 1) + url.search, body, auth });
    if (host === "accounts.spotify.com") return login(res, body);
    if (host === "api.spotify.com") {
      for (const [prefix, held] of spotifyHolds) if (url.pathname.startsWith(`/api.spotify.com/v1${prefix}`)) await held;
      return spotify(req, res, url, auth);
    }
    if (host === "api.anthropic.com") return void model(res);
    res.writeHead(599).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    seen,
    // Queue what the model does next, one entry per model call.
    script: (...next: Turn[]) => void turns.push(...next),
    turnsLeft: () => turns.length,
    modelCallsCut: () => modelCallsCut,
    failSpotify: (path: string, status: number, body?: string, headers?: Record<string, string>) =>
      void spotifyFails.set(path, { status, body, headers }),
    healSpotify: () => spotifyFails.clear(),
    holdSpotify: (path: string, until: Promise<unknown>) => void spotifyHolds.set(path, until),
    to: (host: string) => seen.filter((s) => s.host === host),
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

export type FakeUpstreams = Awaited<ReturnType<typeof startFakeUpstreams>>;
