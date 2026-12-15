// Mock runs stay local-only and faithful: the switch is off by default and
// refused on a deployed host; replays keep the recorded order and spacing,
// echo the visitor's words, stop on abort, and a refine/replace lands on the
// card the browser sent (the right row for a replace).

import test from "node:test";
import assert from "node:assert";
import path from "node:path";
import {
  mockSwitch,
  loadRecordings,
  generateScenario,
  planGenerate,
  planAdjust,
  planPress,
  replaceTarget,
  retime,
  replay,
  type Recorded,
} from "../mockRuns.ts";
import { BUSY_COPY } from "../outage.ts";
import { WireCardSchema } from "../wire.ts";
import { makeRunTrace } from "../runTrace.ts";

const recs = loadRecordings(path.join(import.meta.dirname, "..", "mock"));
const doneOf = (events: Recorded[]) => events.find((e) => e.event === "done")?.data as any;
const typicalCard = () => structuredClone(doneOf(recs.generate.events).card);

test("switch: off unless MOCK_RUNS=1, refused when deployed, speed clamped", () => {
  assert.deepEqual(mockSwitch({}, false), { on: false });
  assert.deepEqual(mockSwitch({ MOCK_RUNS: "true" }, false), { on: false });
  assert.deepEqual(mockSwitch({ MOCK_RUNS: "1" }, false), { on: true, speed: 1 });
  assert.deepEqual(mockSwitch({ MOCK_RUNS: "1", MOCK_SPEED: "4" }, false), { on: true, speed: 4 });
  assert.deepEqual(mockSwitch({ MOCK_RUNS: "1", MOCK_SPEED: "nope" }, false), { on: true, speed: 1 });
  assert.deepEqual(mockSwitch({ MOCK_RUNS: "1", MOCK_SPEED: "9999" }, false), { on: true, speed: 50 });
  const deployed = mockSwitch({ MOCK_RUNS: "1" }, true);
  assert.equal(deployed.on, false);
  assert.match((deployed as { refused: string }).refused, /refused/);
});

test("recordings are real streams in the current vocabulary", () => {
  const gen = recs.generate.events.map((e) => e.event);
  assert.equal(gen[0], "curating");
  assert.equal(gen.at(-1), "done");
  for (const e of ["round", "rounded", "search", "searched", "track", "curated", "resolving", "resolved"]) {
    assert.ok(gen.includes(e), `generate has ${e}`);
  }
  const adj = recs.refine.events.map((e) => e.event);
  assert.equal(adj[0], "adjusting");
  for (const e of ["change", "adjusted", "resolved", "done"]) assert.ok(adj.includes(e), `refine has ${e}`);
  for (const r of [recs.generate, recs.refine]) {
    const ts = r.events.map((e) => e.t);
    assert.deepEqual(ts, [...ts].sort((a, b) => a - b), "t never goes back");
  }
  assert.equal(doneOf(recs.generate.events).card.tracks.length, 8);
  assert.equal(doneOf(recs.generate.events).card.threadId, undefined, "no capture-server thread id");
});

test("scenario by prompt keyword", () => {
  assert.equal(generateScenario("rainy sunday"), "typical");
  assert.equal(generateScenario("make it FAIL please"), "fail");
  assert.equal(generateScenario("slow jazz"), "slow");
  assert.equal(generateScenario("I'm UNSURE about this one"), "unsure");
});

test("generate echoes the prompt and marks a jam card", () => {
  const events = planGenerate(recs.generate, "my own words", { mode: "jam" });
  assert.deepEqual(events.find((e) => e.event === "curating")!.data, { prompt: "my own words" });
  assert.equal(doneOf(events).card.prompt, "my own words");
  assert.equal(doneOf(events).card.mode, "jam");
  assert.equal(events.length, recs.generate.events.length);
  // the recording itself is untouched
  assert.notEqual(doneOf(recs.generate.events).card.prompt, "my own words");
});

test("fail: real frames up to the fifth song, then the route's overloaded error, marked refunded", () => {
  const events = planGenerate(recs.generate, "fail");
  assert.equal(events.filter((e) => e.event === "track").length, 5);
  assert.ok(!events.some((e) => e.event === "done"));
  const last = events.at(-1)!;
  assert.equal(last.event, "error");
  assert.deepEqual(last.data, {
    message: BUSY_COPY,
    code: "curator-busy",
    phase: "curate",
    outage: true,
    refunded: true,
  });
});

test("slow: same frames, 2.5x the time, payload clocks scaled with it, card untouched", () => {
  const typical = planGenerate(recs.generate, "x");
  const slow = planGenerate(recs.generate, "slow");
  assert.equal(slow.length, typical.length);
  assert.equal(slow.at(-1)!.t, Math.round(typical.at(-1)!.t * 2.5));
  const r1 = slow.find((e) => e.event === "rounded")!.data as any;
  const r0 = typical.find((e) => e.event === "rounded")!.data as any;
  assert.equal(r1.ms, Math.round(r0.ms * 2.5));
  assert.equal(doneOf(slow).trace.totalMs, Math.round(doneOf(typical).trace.totalMs * 2.5));
  assert.deepEqual(doneOf(slow).card.tracks, doneOf(typical).card.tracks.map((t: any) => t));
});

test("retime leaves a song's durationMs alone", () => {
  const out = retime([{ t: 10, event: "done", data: { card: { tracks: [{ durationMs: 1000 }] }, trace: { totalMs: 10 } } }], 2);
  assert.deepEqual(out[0], { t: 20, event: "done", data: { card: { tracks: [{ durationMs: 1000 }] }, trace: { totalMs: 20 } } });
});

test("refine: recorded changes merged onto the posted card, adjustment echoed", () => {
  const card = typicalCard();
  card.title = "Renamed by the browser";
  const events = planAdjust(recs, card, "more strings", "refine");
  assert.deepEqual(events[0]!.data, { adjustment: "more strings" });
  const changes = events.filter((e) => e.event === "change").map((e) => (e.data as any).index);
  assert.deepEqual(changes, [3, 4]);
  const done = doneOf(events);
  assert.equal(done.card.title, "Renamed by the browser", "the posted card is the base");
  const recorded = doneOf(recs.refine.events).card.tracks;
  assert.equal(done.card.tracks[3].title, recorded[3].title);
  assert.equal(done.card.tracks[0].title, card.tracks[0].title);
  assert.deepEqual(done.trace.tracks.map((t: any) => t.index), [3, 4]);
});

test("replace: one new song, on the row whose button was pressed", () => {
  const card = typicalCard();
  const adjustment = `Replace track 7 (${card.tracks[6].artist} — ${card.tracks[6].title}) with a different track that fits the mixtape. Keep every other track exactly as it is.`;
  assert.equal(replaceTarget(adjustment), 6);
  assert.equal(replaceTarget("more strings"), null);
  const events = planAdjust(recs, card, adjustment, "replace");
  assert.deepEqual(events.filter((e) => e.event === "change").map((e) => (e.data as any).index), [6]);
  assert.deepEqual(events.filter((e) => e.event === "resolved").map((e) => (e.data as any).index), [6]);
  assert.deepEqual(events.find((e) => e.event === "adjusted")!.data, { count: 1, rounds: 1 });
  const done = doneOf(events);
  assert.notEqual(done.card.tracks[6].title, card.tracks[6].title);
  for (const i of [0, 1, 2, 3, 4, 5, 7]) assert.deepEqual(done.card.tracks[i], card.tracks[i]);
});

test("replace: the position sent as data picks the row, whatever the sentence says", () => {
  for (const at of [0, 7]) {
    const events = planAdjust(recs, typicalCard(), "Replace track 4 (a — b)", "replace", at);
    assert.deepEqual(events.filter((e) => e.event === "change").map((e) => (e.data as any).index), [at]);
  }
});

const uris = (events: Recorded[]) => doneOf(events).card.tracks.map((t: any) => t.spotifyUri);
const swapLine = (i: number) => `Replace track ${i + 1} (a — b) with a different track that fits the mixtape.`;

test("make → refine → replace never repeats a song, and the frames name the song that went in", () => {
  const refined = doneOf(planAdjust(recs, typicalCard(), "more strings", "refine")).card;
  const events = planAdjust(recs, refined, swapLine(6), "replace");
  const after = uris(events);
  assert.equal(new Set(after).size, 8, "eight distinct songs");
  const row = doneOf(events).card.tracks[6];
  for (const name of ["change", "resolving", "resolved"]) {
    const d = events.find((e) => e.event === name)!.data as any;
    assert.deepEqual([d.index, d.artist, d.title], [6, row.artist, row.title], name);
  }
  assert.equal((events.find((e) => e.event === "resolved")!.data as any).matched, row.matchedName);
});

test("a second refine changes the card again, still without repeats", () => {
  const once = doneOf(planAdjust(recs, typicalCard(), "more strings", "refine")).card;
  const twice = planAdjust(recs, once, "even more", "refine");
  assert.notDeepEqual(uris(twice), once.tracks.map((t: any) => t.spotifyUri));
  assert.equal(new Set(uris(twice)).size, 8);
});

test("six replaces in a row: always eight distinct songs", () => {
  let card = typicalCard();
  for (let i = 0; i < 6; i++) {
    const events = planAdjust(recs, card, swapLine(i), "replace");
    card = doneOf(events).card;
    assert.equal(new Set(card.tracks.map((t: any) => t.spotifyUri)).size, 8, `replace ${i + 1}`);
  }
});

test("press: the route's steps and payload, a link whose id names no playlist", () => {
  const { events, result } = planPress("Neon", 8, "mock1");
  assert.deepEqual(events.map((e) => e.event), ["creating", "adding", "done"]);
  assert.deepEqual(events[1]!.data, { count: 8 });
  assert.deepEqual(events[2]!.data, result);
  assert.equal(result.saved, false);
  assert.equal(result.playlistUrl, "https://open.spotify.com/playlist/mock1");
});

test("replay: recorded order and gaps, divided by speed; abort stops it", async () => {
  const events: Recorded[] = [
    { t: 0, event: "a" },
    { t: 100, event: "b", data: { at: 100 } },
    { t: 100, event: "c" },
    { t: 400, event: "d" },
  ];
  const slept: number[] = [];
  const sent: [string, unknown][] = [];
  const sleep = async (ms: number) => void slept.push(ms);
  const end = await replay(events, (e, d) => sent.push([e, d]), { signal: new AbortController().signal, speed: 2, sleep });
  assert.equal(end, "done");
  assert.deepEqual(sent.map((s) => s[0]), ["a", "b", "c", "d"]);
  assert.deepEqual(slept, [50, 150]);
  assert.deepEqual(sent[1]![1], { at: 50 }, "payload clock follows the speed");

  const ac = new AbortController();
  const got: string[] = [];
  const end2 = await replay(events, (e) => got.push(e), {
    signal: ac.signal,
    sleep: async () => ac.abort(),
  });
  assert.equal(end2, "aborted");
  assert.deepEqual(got, ["a"]);
});

test("unsure: the real make with its last song unconfirmed, in the real unresolved shape", () => {
  const typical = planGenerate(recs.generate, "x");
  const events = planGenerate(recs.generate, "unsure");
  assert.deepEqual(events.map((e) => e.event), typical.map((e) => e.event), "same frames, same order");
  assert.deepEqual(events.map((e) => e.t), typical.map((e) => e.t), "same timing");
  const resolved = events.filter((e) => e.event === "resolved").map((e) => e.data as any);
  assert.deepEqual(resolved.find((d) => d.index === 7), {
    index: 7,
    artist: "Com Truise",
    title: "Closed",
    resolved: false,
    matched: null,
  });
  assert.equal(resolved.filter((d) => d.resolved === true).length, 7);
  const done = doneOf(events);
  assert.equal(done.verified, 7);
  const card = WireCardSchema.parse(done.card);
  // what spotify.ts resolveTrack returns for an unresolved song: the
  // curator's fields and resolved:false, none of Spotify's
  const was = typicalCard().tracks[7];
  assert.deepEqual(Object.keys(done.card.tracks[7]).sort(), ["artist", "note", "ref", "resolved", "title"]);
  assert.deepEqual(card.tracks[7], { ref: was.ref, artist: was.artist, title: was.title, note: was.note, resolved: false });
  for (let i = 0; i < 7; i++) assert.deepEqual(done.card.tracks[i], typicalCard().tracks[i]);
  // the trace row is what runTrace.ts gives an unresolved song
  const real = makeRunTrace().sources([{ index: 7, ...done.card.tracks[7] }]);
  assert.deepEqual(done.trace.tracks.find((t: any) => t.index === 7), real[0]);
  assert.deepEqual(real[0], { index: 7, source: "unmatched", from: [] });
  // the recording itself is untouched
  assert.equal(doneOf(recs.generate.events).card.tracks[7].resolved, true);
});

test("unsure: replacing the unconfirmed song brings in a confirmed one, no repeats", () => {
  const card = doneOf(planGenerate(recs.generate, "unsure")).card;
  const events = planAdjust(recs, card, swapLine(7), "replace");
  const after = doneOf(events).card.tracks;
  assert.equal(after[7].resolved, true);
  assert.equal(doneOf(events).verified, 8);
  const names = after.map((t: any) => `${t.artist} — ${t.title}`.toLowerCase());
  assert.equal(new Set(names).size, 8, "eight distinct songs by name");
});
