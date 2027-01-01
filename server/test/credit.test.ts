// One search per song (client/src/runLog.ts creditOf / creditSources): a
// search for "Tycho" can return The xx too, and that song belongs to the
// search for "The xx". Each song is credited to exactly one search: the one
// `from` names alone; else the one whose query names its artist; else the
// best rank, ties to the earliest search. Nothing to credit → no search.

import test from "node:test";
import assert from "node:assert";
import { creditOf, creditSources, namesArtist, newRunLog } from "../../client/src/runLog.ts";
import { songOrigin } from "../../client/src/plainRun.ts";
import { runSteps } from "../../client/src/runSteps.ts";
import type { RunLog } from "../../client/src/runLog.ts";
import type { TrackSource } from "../../client/src/types.ts";

const S = [
  { id: 1, query: "Tycho" },
  { id: 2, query: "The xx" },
  { id: 3, query: "chillwave instrumentals" },
];
const src = (from: number[], hits?: TrackSource["hits"]): TrackSource => ({ index: 0, source: "search", from, ...(hits ? { hits } : {}) });

test("cited: a lone search in `from` wins, whatever the ranks say", () => {
  assert.strictEqual(creditOf(src([3], [{ id: 3, rank: 9, of: 10 }]), S, "The xx"), 3);
  // an id the run never asked is not a citation
  assert.strictEqual(creditOf(src([3, 99]), S, "The xx"), 3);
});

test("a query naming the artist beats a better rank", () => {
  const s = src([1, 2], [{ id: 1, rank: 1, of: 10 }, { id: 2, rank: 3, of: 10 }]);
  assert.strictEqual(creditOf(s, S, "The xx"), 2);
  assert.ok(namesArtist("The xx", "the XX"));
  assert.ok(namesArtist("Ólafur Arnalds", "olafur arnalds near light"));
  assert.ok(!namesArtist("The xx", "Tycho"));
});

test("no query names the artist: best rank; a rank tie goes to the earliest search", () => {
  assert.strictEqual(creditOf(src([1, 3], [{ id: 1, rank: 4, of: 10 }, { id: 3, rank: 2, of: 10 }]), S, "Bonobo"), 3);
  assert.strictEqual(creditOf(src([3, 1], [{ id: 1, rank: 2, of: 10 }, { id: 3, rank: 2, of: 10 }]), S, "Bonobo"), 1);
  assert.strictEqual(creditOf(src([3, 1]), S, "Bonobo"), 1); // no ranks at all
});

test("a song with no hits reads “Picked without a search”, and every reader sees one credit", () => {
  assert.strictEqual(creditOf(src([]), S, "The xx"), null);
  assert.strictEqual(creditOf(src([42]), S, "The xx"), null);
  const log: RunLog = {
    ...newRunLog("make", 1, "rain"),
    status: "done",
    searches: S.map((s, i) => ({ ...s, at: i * 10, doneAt: i * 10 + 5, count: 10 })) as RunLog["searches"],
    writes: [
      { index: 0, artist: "The xx", title: "Intro", at: 50 },
      { index: 1, artist: "Bonobo", title: "Kerala", at: 51 },
    ],
    trackKeys: ["a", "b"],
  };
  log.sources = creditSources(
    [
      { index: 0, source: "search", from: [1, 2], hits: [{ id: 1, rank: 3, of: 10 }, { id: 2, rank: 1, of: 10 }] },
      { index: 1, source: "search", from: [42] },
    ],
    log.searches,
    log.writes
  );
  assert.deepStrictEqual(log.sources![0], { index: 0, source: "search", from: [2], hits: [{ id: 2, rank: 1, of: 10 }] });
  assert.strictEqual(songOrigin([log], "b", { resolved: true }), "Picked without a search");
  assert.strictEqual(songOrigin([log], "a", { resolved: true }), "From “The xx” · Spotify's top result");
  // the step list: "Tycho" credits nothing ("not used"), "The xx" credits song 0 with no note
  const qs = runSteps(log).steps.flatMap((s) => s.queries);
  const tycho = qs.find((q) => q.id === 1)!;
  const xx = qs.find((q) => q.id === 2)!;
  assert.deepStrictEqual(tycho.songs, []);
  assert.match(tycho.note ?? "", /not used/);
  assert.deepStrictEqual(xx.songs, [0]);
  assert.deepStrictEqual(xx.strangers, []);
});
