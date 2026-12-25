// Mock runs: a LOCAL-ONLY replay of recorded real runs, so the owner can click
// through the whole screen (make → refine → replace → save) without paying the
// model or Spotify and without spending the daily run caps (runCaps.ts).
//
// Off unless MOCK_RUNS=1, and refused outright on a deployed host — the same
// DEPLOYED bit index.ts already computes, passed in here rather than re-derived.
// When on, index.ts answers the run routes and /api/playlist from this module
// BEFORE the curator check, the caps, usage, metrics and the runs book, so a
// mock run counts nowhere and writes nothing to disk.
//
// The recordings (server/mock/*.json) are real SSE captures: every frame the
// server sent, stamped with `t`, ms since the request left. Replay keeps their
// order and their spacing. What is derived rather than recorded, and says so:
//   - "fail": the real make, cut after its fifth song, ending in the exact
//     error frame the route sends for an overloaded model (outage.ts +
//     failureCode.ts compute it, so the wording cannot drift)
//   - "slow": the same real make, 2.5× slower, payload clocks included
//   - "unsure": the same real make, but Spotify could not confirm its last
//     song: that row comes back the way spotify.ts resolveTrack returns an
//     unresolved track (the curator's fields + resolved:false, no Spotify
//     fields), its `resolved` frame says so, `verified` is 7, and its trace
//     row is what runTrace.ts sources() gives an unresolved song ("unmatched")
//     — so the card offers "Save 7 of 8"
//   - a refine is the recorded refine merged onto the card the browser sent
//     (so undo, redo and a second refine stay coherent); a replace is ONE
//     change, on the row whose button was pressed (planAdjust says how the
//     new songs are picked so none repeats)
//
// MOCK_SPEED=4 plays everything four times faster. The client places marks by
// the server's own `at`/`ms` clocks as well as by arrival (client/src/runLog.ts),
// so a speed-up scales those payload fields too — the panel stays consistent.
//
// Pure apart from loadRecordings (a file read) and abortableSleep (a timer):
// unit-tested in test/mockRuns.test.ts with an injected sleep.

import { readFileSync } from "node:fs";
import path from "node:path";
import { classifyUpstream } from "./outage.ts";
import { runFailureCode } from "./failureCode.ts";
import { refundsRun } from "./runCaps.ts";

type Recorded = { t: number; event: string; data?: unknown };
type Recording = { events: Recorded[] };
type Recordings = { generate: Recording; refine: Recording };

type Row = { artist: string; title: string; spotifyUri?: string | null; resolved?: boolean; matchedName?: string };
type PostedCard = { tracks: Row[]; prompt?: string };

type MockSwitch = { on: true; speed: number } | { on: false; refused?: string };

const SLOW_FACTOR = 2.5; // "slow": how much longer than the real run
const FAIL_AFTER_TRACKS = 5; // "fail": songs written before the error
const MAX_SPEED = 50;
const MIN_SPEED = 0.1;

// ms fields the server stamps on its own clock (runTrace.ts). `durationMs` is
// a song's length, not a run clock, and the card is never scaled anyway.
const CLOCK_KEYS = new Set(["at", "ms", "waitMs", "callMs", "totalMs", "checkMs", "searchCallMs", "searchLiveCallMs"]);

function mockSwitch(env: Record<string, string | undefined>, deployed: boolean): MockSwitch {
  if (env.MOCK_RUNS !== "1") return { on: false };
  if (deployed) {
    return {
      on: false,
      refused: "[mock] MOCK_RUNS=1 refused: this host counts as deployed (DEPLOYED) — mock runs are local-only; serving real runs.",
    };
  }
  const raw = Number(env.MOCK_SPEED ?? 1);
  const speed = Number.isFinite(raw) && raw > 0 ? Math.min(MAX_SPEED, Math.max(MIN_SPEED, raw)) : 1;
  return { on: true, speed };
}

function banner(speed: number): string {
  return (
    `[mock] ######## MOCK RUNS ON — make, refine, replace and save replay recorded runs ` +
    `(speed ×${speed}); no model, no Spotify, no caps, nothing is saved; ` +
    `a prompt with "fail", "slow" or "unsure" plays that derived run ########`
  );
}

function loadRecordings(dir: string): Recordings {
  const read = (name: string): Recording => JSON.parse(readFileSync(path.join(dir, `${name}.json`), "utf8"));
  return { generate: read("generate"), refine: read("refine") };
}

const clone = <T>(v: T): T => structuredClone(v);

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

// Multiply every server-clock field by `f`, everywhere except inside a card.
function scaleClocks(v: unknown, f: number): unknown {
  if (Array.isArray(v)) return v.map((x) => scaleClocks(x, f));
  if (!isObj(v)) return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    if (k === "card") out[k] = x;
    else if (CLOCK_KEYS.has(k) && typeof x === "number") out[k] = Math.round(x * f);
    else out[k] = scaleClocks(x, f);
  }
  return out;
}

// `factor` > 1 stretches, < 1 compresses: both the gaps and the payload clocks.
function retime(events: Recorded[], factor: number): Recorded[] {
  if (factor === 1) return events;
  return events.map((e) => ({ t: Math.round(e.t * factor), event: e.event, data: scaleClocks(e.data, factor) }));
}

type GenerateScenario = "typical" | "fail" | "slow" | "unsure";

function generateScenario(prompt: string): GenerateScenario {
  if (/fail/i.test(prompt)) return "fail";
  if (/slow/i.test(prompt)) return "slow";
  if (/unsure/i.test(prompt)) return "unsure";
  return "typical";
}

const UNSURE_ROW = 7; // "unsure": the song Spotify could not confirm (the last)
// what only a resolved track carries (spotify.ts resolveTrack)
const SPOTIFY_FIELDS = ["spotifyUrl", "spotifyUri", "albumArt", "matchedName", "durationMs", "year"];

// The error frame /api/generate/stream sends when the model is overloaded
// (a 529), built by the same two functions the route uses.
function busyError(phase: "curate") {
  const err = { status: 529 };
  const upstream = classifyUpstream(err, true);
  const code = runFailureCode(err, upstream, phase);
  // `refunded` as the route would send it (runCaps.ts refundsRun). Display
  // only: a mock run is never counted, so nothing is actually given back.
  return { message: upstream.message, code, phase, outage: true, ...(refundsRun(code) ? { refunded: true } : {}) };
}

// "unsure": one row turned into an unconfirmed song, frames and card alike.
function unconfirm(events: Recorded[], index: number) {
  for (const e of events) {
    const d = isObj(e.data) ? e.data : null;
    if (!d) continue;
    if (e.event === "resolved" && d.index === index) {
      d.resolved = false;
      d.matched = null;
    }
    if (e.event === "done" && isObj(d.card) && Array.isArray(d.card.tracks)) {
      const row = d.card.tracks[index];
      if (isObj(row)) {
        for (const k of SPOTIFY_FIELDS) delete row[k];
        row.resolved = false;
      }
      d.verified = d.card.tracks.filter((t) => isObj(t) && t.resolved === true).length;
      if (isObj(d.trace) && Array.isArray(d.trace.tracks)) {
        d.trace.tracks = d.trace.tracks.map((t) =>
          isObj(t) && t.index === index ? { index, source: "unmatched", from: [] } : t
        );
      }
    }
  }
}

function planGenerate(rec: Recording, prompt: string, opts: { mode?: string } = {}): Recorded[] {
  const scenario = generateScenario(prompt);
  let events = clone(rec.events);
  for (const e of events) {
    if (e.event === "curating" && isObj(e.data)) e.data.prompt = prompt;
    if (e.event === "done" && isObj(e.data) && isObj(e.data.card)) {
      e.data.card.prompt = prompt;
      if (opts.mode === "jam") e.data.card.mode = "jam";
    }
  }
  if (scenario === "fail") {
    const cut = events.findIndex((e) => e.event === "track" && isObj(e.data) && e.data.index === FAIL_AFTER_TRACKS - 1);
    const kept = events.slice(0, cut + 1);
    const next = events[cut + 1];
    const t = next ? next.t : (kept.at(-1)?.t ?? 0) + 500;
    events = [...kept, { t, event: "error", data: busyError("curate") }];
  }
  if (scenario === "slow") events = retime(events, SLOW_FACTOR);
  if (scenario === "unsure") unconfirm(events, UNSURE_ROW);
  return events;
}

// "Replace track 4 (…)" → 3. The client's canned replace instruction
// (client/src/hooks/useRefine.ts swap); null for anything else.
function replaceTarget(adjustment: string): number | null {
  const m = /^Replace track (\d+) \(/.exec(adjustment);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 ? n - 1 : null;
}

const rowKey = (t: Row) => t.spotifyUri || `${t.artist} — ${t.title}`.toLowerCase();

// The recorded refine, re-pointed at the card the browser actually sent.
// Its timing and frames are the recording's; WHICH rows change and to WHAT is
// decided against the posted card, so the result never repeats a song:
//   - refine: the recorded rows (index mod card length) change
//   - replace: one change, on the row at `position`, or (an older tab, which
//     sends none) the row named by "Replace track N ("
// and each new song is the first of the pool — the refine's own new songs,
// then the make's eight — that is not on the card yet. Only ten real songs
// exist across the two recordings, so a second refine brings back the two
// songs the first one took out.
function planAdjust(recs: Recordings, card: PostedCard, adjustment: string, kind: "refine" | "replace", position: number | null = null): Recorded[] {
  const events = clone(recs.refine.events);
  const doneData = (r: Recording) => {
    const d = r.events.find((e) => e.event === "done")?.data;
    return isObj(d) && isObj(d.card) ? (d.card as PostedCard) : { tracks: [] };
  };
  const recCard = doneData(recs.refine);
  const recordedIdx = events
    .filter((e) => e.event === "change" && isObj(e.data))
    .map((e) => (e.data as { index: number }).index);
  const n = card.tracks.length;
  // recorded row index → row on the posted card
  const moves = new Map<number, number>();
  if (kind === "replace") {
    const from = recordedIdx[0];
    const target = position ?? replaceTarget(adjustment);
    if (from !== undefined) moves.set(from, Math.min(target ?? from, n - 1));
  } else {
    const used = new Set<number>();
    for (const i of recordedIdx) {
      const to = i % n;
      if (!used.has(to)) {
        used.add(to);
        moves.set(i, to);
      }
    }
  }
  const pool = [...recordedIdx.map((i) => recCard.tracks[i]), ...doneData(recs.generate).tracks].filter(
    (t): t is Row => Boolean(t)
  );
  const taken = new Set(card.tracks.map(rowKey));
  // recorded row index → the song that goes in
  const picks = new Map<number, Row>();
  for (const from of moves.keys()) {
    const row = pool.find((t) => !taken.has(rowKey(t))) ?? recCard.tracks[from];
    if (!row) continue;
    taken.add(rowKey(row));
    picks.set(from, clone(row));
  }
  const tracks = card.tracks.slice();
  for (const [from, to] of moves) {
    const row = picks.get(from);
    if (row) tracks[to] = row;
  }
  const out: Recorded[] = [];
  for (const e of events) {
    const d = isObj(e.data) ? e.data : null;
    if (["change", "resolving", "resolved"].includes(e.event) && d && typeof d.index === "number") {
      const to = moves.get(d.index);
      const row = picks.get(d.index);
      if (to === undefined || !row) continue;
      const named: Record<string, unknown> = { ...d, index: to, artist: row.artist, title: row.title };
      if (e.event === "resolved") {
        named.resolved = row.resolved === true;
        named.matched = typeof row.matchedName === "string" ? row.matchedName : `${row.artist} — ${row.title}`;
      }
      out.push({ ...e, data: named });
    } else if (e.event === "adjusting" && d) {
      out.push({ ...e, data: { ...d, adjustment } });
    } else if (e.event === "adjusted" && d) {
      out.push({ ...e, data: { ...d, count: picks.size } });
    } else if (e.event === "done" && d) {
      const trace = isObj(d.trace) ? d.trace : {};
      const traced = Array.isArray(trace.tracks) ? (trace.tracks as { index: number }[]) : [];
      out.push({
        ...e,
        data: {
          ...d,
          card: { ...card, tracks },
          verified: tracks.filter((t) => t.resolved === true).length,
          trace: {
            ...trace,
            tracks: traced.filter((t) => picks.has(t.index)).map((t) => ({ ...t, index: moves.get(t.index)! })),
          },
        },
      });
    } else out.push(e);
  }
  return out;
}

// Save: the two steps createPlaylist announces (spotify.ts), then the route's
// done payload. The link is on open.spotify.com because the client only keeps
// (and restores after a reload) a saved link there (client/src/currentCard.ts,
// recent.ts); its id starts "mock" and names no playlist, so it opens
// Spotify's not-found page.
function planPress(name: string, count: number, id: string) {
  const result = { playlistUrl: `https://open.spotify.com/playlist/${id}`, playlistId: id, saved: false };
  const events: Recorded[] = [
    { t: 300, event: "creating", data: { name } },
    { t: 700, event: "adding", data: { count } },
    { t: 1100, event: "done", data: result },
  ];
  return { events, result };
}

type Sleep = (ms: number, signal: AbortSignal) => Promise<void>;

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done);
  });
}

// Send each frame at its recorded `t` divided by `speed`. Stops at once on abort.
async function replay(
  events: Recorded[],
  send: (event: string, data: unknown) => void,
  { signal, speed = 1, sleep = abortableSleep }: { signal: AbortSignal; speed?: number; sleep?: Sleep }
): Promise<"done" | "aborted"> {
  const timed = retime(events, 1 / speed);
  let clock = 0;
  for (const e of timed) {
    const wait = e.t - clock;
    if (wait > 0) await sleep(wait, signal);
    clock = Math.max(clock, e.t);
    if (signal.aborted) return "aborted";
    send(e.event, e.data);
  }
  return "done";
}

export type { Recorded, Recording, Recordings, MockSwitch, GenerateScenario };
export {
  mockSwitch,
  banner,
  loadRecordings,
  generateScenario,
  planGenerate,
  planAdjust,
  planPress,
  replaceTarget,
  retime,
  replay,
  abortableSleep,
};
