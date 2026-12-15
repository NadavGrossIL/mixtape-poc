// The open "How it was made" as a step list (client/src/runSteps.ts,
// 2026-11-29): one row per thing the curator did, from real events only,
// every search in exactly one row, plain words, and no hostile log prints
// NaN, undefined, null or Infinity.

import test from "node:test";
import assert from "node:assert";
import { type RunLog, type RunLogEvent, newRunLog, runLogReducer, songNumber } from "../../client/src/runLog.ts";
import { andList, haltSentence, notesLine, runSteps, songCredits, stepDuration, takeLine, visitorSteps } from "../../client/src/runSteps.ts";

const A = (at: number) => ({ at, arrival: at + 100 });
const play = (events: RunLogEvent[], kind: RunLog["kind"] = "make", ask = "rainy sunday folk") =>
  events.reduce(runLogReducer, newRunLog(kind, 1, ask));
const BAD = /NaN|undefined|null|Infinity|call \d|round|queued|summed|asked/;
const words = (log: RunLog, now?: number) => {
  const l = runSteps(log, now);
  return [
    ...[...l.steps, ...visitorSteps(l)].flatMap((s) => [s.sentence, stepDuration(s.ms), ...s.queries.flatMap((q) => [q.query, q.note ?? ""])]),
    notesLine(log) ?? "",
  ];
};
const searched = (id: number, at: number, over: Record<string, unknown> = {}) =>
  ({ type: "searched", id, outcome: "results", cached: false, count: 10, ...A(at), ...over }) as RunLogEvent;

// two calls that search, then one that writes, then the check
const typical = () =>
  play([
    { type: "curating", ...A(0) },
    { type: "round", n: 1, ...A(10) },
    { type: "rounded", n: 1, searches: 3, ...A(210) },
    { type: "search", id: 1, query: "Nick Drake", ...A(220) },
    { type: "search", id: 2, query: "Norah Jones Don't Know Why", ...A(225) },
    { type: "search", id: 3, query: "pink moon era folk", ...A(230) },
    searched(1, 600),
    searched(2, 650, { cached: true }),
    searched(3, 700),
    { type: "round", n: 2, ...A(720) },
    { type: "rounded", n: 2, searches: 1, ...A(1800) },
    { type: "search", id: 4, query: "Vashti Bunyan", ...A(1810) },
    searched(4, 2200),
    { type: "round", n: 3, ...A(2210) },
    { type: "write", index: 0, artist: "Nick Drake", title: "Pink Moon", ...A(3000) },
    { type: "write", index: 1, artist: "Norah Jones", title: "Don't Know Why", ...A(3500) },
    { type: "rounded", n: 3, committed: true, ...A(4800) },
    { type: "checking", ...A(4810) },
    { type: "check", index: 0, resolved: true, ...A(4830) },
    { type: "check", index: 1, resolved: true, ...A(4848) },
  ]);
const finish = (log: RunLog, tracks: unknown = [], status: "done" | "stopped" | "failed" = "done", at = 4900, cause?: string) =>
  runLogReducer(log, {
    type: "end",
    status,
    ...(cause ? { cause: cause as never } : {}),
    trace: { tracks } as never,
    arrival: at + 100,
  });

test("a typical run: thinking rows by what each call did, searches batched between them, the check last", () => {
  const done = finish(typical(), [
    { index: 0, source: "search", from: [1], hits: [{ id: 1, rank: 1, of: 10 }] },
    { index: 1, source: "search", from: [2] },
  ]);
  const l = runSteps(done);
  assert.deepStrictEqual(
    l.steps.map((s) => s.sentence),
    [
      "Read your prompt and chose what to look up",
      "Turned your prompt into 3 Spotify searches",
      "Read the results and chose what else to look up",
      "Ran 1 more Spotify search",
      "Chose the 2 songs and wrote the notes",
      "Checked every song on Spotify",
    ]
  );
  assert.deepStrictEqual(l.steps.map((s) => s.n), [1, 2, 3, 4, 5, 6]);
  // every search in exactly one row
  assert.strictEqual(l.steps.flatMap((s) => s.queries).length, done.searches.length);
  const q = l.steps[1]!.queries;
  assert.deepStrictEqual(q.map((x) => x.songs), [[0], [1], []]);
  assert.deepStrictEqual(q.map((x) => x.note), [null, null, "not used"]);
  // "reused" left the visitor's view (2026-11-30): no field says it
  assert.ok(q.every((x) => !("reused" in x)));
  // the writing step owns the songs, for a card-row hover
  assert.deepStrictEqual(l.steps[4]!.writes, [0, 1]);
  assert.strictEqual(l.totalMs, done.totalMs);
  // one unit everywhere: 38 ms is "0.1s", never "38 ms"
  assert.strictEqual(stepDuration(l.steps[5]!.ms), "0.1s");
  assert.strictEqual(stepDuration(200), "0.2s");
  for (const w of words(done)) assert.doesNotMatch(w, BAD);
});

test("zero searches: one call that writes says so, and no search row is made up", () => {
  const log = finish(
    play([
      { type: "round", n: 1, ...A(10) },
      { type: "write", index: 0, artist: "a", title: "b", ...A(900) },
      { type: "rounded", n: 1, committed: true, ...A(2000) },
    ])
  );
  const l = runSteps(log);
  assert.deepStrictEqual(l.steps.map((s) => s.sentence), ["Read your prompt, chose the 1 song and wrote the notes"]);
  assert.ok(l.steps.every((s) => s.tone !== "spotify"));
});

test("a call that asked for nothing and wrote nothing thought it over", () => {
  const log = finish(
    play([
      { type: "round", n: 1, ...A(10) },
      { type: "rounded", n: 1, ...A(500) },
      { type: "round", n: 2, ...A(510) },
      { type: "write", index: 0, artist: "a", title: "b", ...A(900) },
      { type: "rounded", n: 2, committed: true, ...A(1500) },
    ])
  );
  assert.deepStrictEqual(runSteps(log).steps.map((s) => s.sentence), ["Thought it over", "Chose the 1 song and wrote the notes"]);
});

test("refused searches are not run, and a batch of only refusals says the limit", () => {
  const log = finish(
    play([
      { type: "round", n: 1, ...A(10) },
      { type: "rounded", n: 1, searches: 2, ...A(200) },
      { type: "search", id: 1, query: "a", ...A(210) },
      { type: "search", id: 2, query: "b", ...A(211) },
      searched(1, 500),
      searched(2, 212, { outcome: "budget" }),
      { type: "round", n: 2, ...A(520) },
      { type: "rounded", n: 2, searches: 1, ...A(900) },
      { type: "search", id: 3, query: "c", ...A(910) },
      searched(3, 911, { outcome: "repeat-cap" }),
      { type: "search", id: 4, query: "d", ...A(912) },
      searched(4, 950, { outcome: "failed" }),
    ])
  );
  const l = runSteps(log);
  const batches = l.steps.filter((s) => s.key.startsWith("batch"));
  assert.strictEqual(batches[0]!.sentence, "Turned your prompt into 1 Spotify search");
  // the run ended with sources naming no song: the one that ran led nowhere
  assert.deepStrictEqual(batches[0]!.queries.map((q) => q.note), ["not used", "not run: search limit reached"]);
  assert.strictEqual(batches[1]!.sentence, "Ran 1 more Spotify search");
  assert.deepStrictEqual(batches[1]!.queries.map((q) => q.note), ["not run: search limit reached", "Spotify didn't answer"]);
  for (const w of words(log)) assert.doesNotMatch(w, BAD);
});

test("live: the row in progress is present tense and grows to now", () => {
  const live = play([
    { type: "round", n: 1, ...A(10) },
    { type: "rounded", n: 1, searches: 2, ...A(200) },
    { type: "search", id: 1, query: "a", ...A(210) },
    { type: "search", id: 2, query: "b", ...A(211) },
    searched(1, 500),
  ]);
  const l = runSteps(live, 900);
  const last = l.steps.at(-1)!;
  assert.strictEqual(last.sentence, "Turning your prompt into 2 Spotify searches…");
  assert.ok(last.running);
  assert.strictEqual(last.ms, 900 - 210);
  assert.strictEqual(last.queries[1]!.pending, true);
  assert.ok(l.live);
  const first = runSteps(play([{ type: "round", n: 1, ...A(10) }]), 2000);
  assert.deepStrictEqual(first.steps.map((s) => s.sentence), ["Reading your prompt…"]);
  const writing = runSteps(
    play([
      { type: "round", n: 1, ...A(10) },
      { type: "write", index: 0, artist: "a", title: "b", ...A(900) },
    ]),
    1200
  );
  assert.strictEqual(writing.steps[0]!.sentence, "Choosing the songs and writing the notes…");
});

test("a halted run ends with when and why, in the spine's words; a cut-off call says it was cut", () => {
  const cut = play([
    { type: "round", n: 1, ...A(10) },
    { type: "rounded", n: 1, searches: 1, ...A(200) },
    { type: "search", id: 1, query: "a", ...A(210) },
    searched(1, 500),
    { type: "round", n: 2, ...A(520) },
  ]);
  const stopped = finish(cut, [], "stopped", 11000);
  const l = runSteps(stopped);
  assert.deepStrictEqual(l.steps.map((s) => s.sentence), [
    "Read your prompt and chose what to look up",
    "Turned your prompt into 1 Spotify search",
    "Was reading the results",
    "Stopped by you at 11.0s",
  ]);
  assert.strictEqual(l.steps.at(-1)!.n, null);
  assert.strictEqual(l.steps.at(-1)!.tone, null);
  assert.strictEqual(runSteps(finish(cut, [], "failed", 11000, "deadline")).steps.at(-1)!.sentence, "Timed out at 11.0s");
  // FAILED is not STOPPED, in the Notice's words (panel round 4)
  // the cause is the Notice's alone (2026-11-30, blind panel): the row says when
  assert.strictEqual(haltSentence({ status: "failed", cause: null }, 3000), "Failed at 3.0s");
  assert.strictEqual(haltSentence({ status: "failed", cause: "curator-busy" }, 3000), "Failed at 3.0s");
  assert.strictEqual(haltSentence({ status: "failed", cause: "deadline" }, 3000), "Timed out at 3.0s");
  assert.strictEqual(haltSentence({ status: "stopped", cause: null }, 3000), "Stopped by you at 3.0s");
  // a query Spotify never answered before the halt
  const pending = finish(play([{ type: "search", id: 1, query: "x", ...A(10) }]), [], "stopped", 900);
  assert.strictEqual(runSteps(pending).steps[0]!.queries[0]!.note, "Spotify didn't answer");
});

test("a refine and a replace use the same grammar, in their own words", () => {
  const refine = finish(
    play(
      [
        { type: "round", n: 1, ...A(10) },
        { type: "rounded", n: 1, searches: 1, ...A(300) },
        { type: "search", id: 1, query: "Bonobo", ...A(310) },
        searched(1, 600),
        { type: "round", n: 2, ...A(610) },
        { type: "write", index: 2, artist: "Bonobo", title: "Kiara", ...A(900) },
        { type: "write", index: 5, artist: "Tycho", title: "Awake", ...A(950) },
        { type: "rounded", n: 2, committed: true, ...A(1500) },
        { type: "checking", ...A(1510) },
        { type: "check", index: 2, resolved: true, ...A(1520) },
        { type: "check", index: 5, resolved: false, ...A(1530) },
      ],
      "refine",
      "more instrumental"
    ),
    [{ index: 2, source: "search", from: [1] }],
    "done",
    1600
  );
  const l = runSteps(refine);
  assert.deepStrictEqual(l.steps.map((s) => s.sentence), [
    "Read your note “more instrumental” and chose what to look up",
    "Ran 1 Spotify search",
    "Swapped 2 songs",
    "Checked 2 new songs on Spotify — 1 confirmed, 06 not",
  ]);
  // named where the song sits on the card now
  assert.strictEqual(runSteps(refine, undefined, { position: () => "03" }).steps.at(-1)!.sentence, "Checked 2 new songs on Spotify — 1 confirmed, 03 not");
  // all found: "Found", never "Checked" above the notes line's "not checked"
  const allFound = { ...refine, checks: refine.checks.map((c) => ({ ...c, resolved: true })) };
  assert.strictEqual(runSteps(allFound).steps.at(-1)!.sentence, "Found 2 new songs on Spotify");
  const one = { ...allFound, writes: allFound.writes.slice(0, 1), checks: allFound.checks.slice(0, 1) };
  assert.strictEqual(runSteps(one).steps.at(-1)!.sentence, "Found 1 new song on Spotify");
  assert.strictEqual(takeLine({ ...refine, take: 2 }), "Take 2 · “more instrumental” · swapped 2 songs · 2s");
  const direct = finish(
    play(
      [
        { type: "round", n: 1, ...A(10) },
        { type: "write", index: 4, artist: "a", title: "b", ...A(900) },
        { type: "rounded", n: 1, committed: true, ...A(1500) },
      ],
      "replace",
      ""
    ),
    [],
    "done",
    1600
  );
  assert.deepStrictEqual(runSteps(direct).steps.map((s) => s.sentence), ["Read the card and picked a new song"]);
  // a song the check refused is one song, never "the songs"
  const bounced = { ...direct, calls: [{ n: 1, at: 0, doneAt: 5, committed: true }, { n: 2, at: 8, doneAt: 1500, committed: true }] };
  assert.strictEqual(runSteps(bounced).steps[0]!.sentence, "Picked a song; the check sent it back");
  assert.strictEqual(takeLine({ ...direct, take: 3 }), "Take 3 · replaced song 05 · 2s");
  assert.strictEqual(takeLine({ ...newRunLog("make", 1, "x"), totalMs: 22400, status: "done" }), "Take 1 · from your prompt · 22s");
  assert.strictEqual(takeLine(newRunLog("refine", 2, "slower")), "Take 2 · “slower” · in progress");
});

test("an older log with no model calls: searches and the check only, no thinking made up", () => {
  const log = finish(
    play([
      { type: "search", id: 1, query: "a", ...A(100) },
      searched(1, 400),
      { type: "checking", ...A(4000) },
      { type: "check", index: 0, resolved: true, ...A(4010) },
    ])
  );
  const l = runSteps(log);
  assert.deepStrictEqual(l.steps.map((s) => s.tone), ["spotify", "spotify"]);
});

test("hostile logs never print NaN, undefined, null or Infinity", () => {
  const base = finish(typical());
  const hostile = [
    { ...base, totalMs: NaN },
    { ...base, calls: "nope" },
    { ...base, calls: [{ n: 1, at: NaN, doneAt: 5 }, { n: "2", at: 4 }, null] },
    { ...base, searches: [{ id: 1, query: undefined, at: 4, doneAt: Infinity, outcome: null }, null] },
    { ...base, writes: null, checks: [{ index: 0, at: NaN }], sources: "x", changed: null, trackKeys: undefined },
    { ...base, marks: null, ask: undefined, take: NaN },
    { ...base, status: "failed", cause: undefined },
  ] as unknown as RunLog[];
  for (const h of hostile) {
    for (const w of words(h)) assert.doesNotMatch(w, /NaN|undefined|null|Infinity/);
    assert.doesNotMatch(takeLine(h), /NaN|undefined|null|Infinity/);
  }
  assert.deepStrictEqual(runSteps(null).steps, []);
});

test("paced: the run ended but the sleeve still puts its marks down, so the check row states no result yet", () => {
  const done = finish(typical());
  assert.strictEqual(runSteps(done, undefined, { paced: true }).steps.at(-1)!.sentence, "Checked the songs on Spotify");
  assert.strictEqual(runSteps(done).steps.at(-1)!.sentence, "Checked every song on Spotify");
});

// 2026-11-30, blind panel: "Checked every song" sat over a row "not on Spotify"
test("the check row names the songs Spotify couldn't confirm, from the same per-song results the card shows", () => {
  const base = finish(typical());
  const at = base.checks[0]!.at;
  const n = 8;
  const done = {
    ...base,
    writes: Array.from({ length: n }, (_, i) => ({ ...base.writes[0]!, index: i })),
    checks: Array.from({ length: n }, (_, i) => ({ index: i, resolved: true, at: at + i })),
  };
  assert.strictEqual(runSteps(done).steps.at(-1)!.sentence, "Checked every song on Spotify");
  const miss = (ixs: number[]) => ({ ...done, checks: done.checks.map((c) => ({ ...c, resolved: !ixs.includes(c.index) })) });
  const last = (ixs: number[]) => runSteps(miss(ixs)).steps.at(-1)!.sentence;
  const idx = done.checks.map((c) => c.index);
  assert.strictEqual(last([7]), "Checked 8 songs on Spotify — 7 confirmed, 08 not");
  assert.strictEqual(last([7, 5]), "Checked 8 songs on Spotify — 6 confirmed, 06 and 08 not");
  assert.strictEqual(last([idx[n - 1]!]), `Checked ${n} songs on Spotify — ${n - 1} confirmed, ${songNumber(idx[n - 1]!)} not`);
  assert.strictEqual(
    last([idx[n - 1]!, idx[0]!]),
    `Checked ${n} songs on Spotify — ${n - 2} confirmed, ${songNumber(idx[0]!)} and ${songNumber(idx[n - 1]!)} not`
  );
  // the card's current numbers, not the write index
  assert.match(runSteps(miss([idx[0]!]), undefined, { position: () => "07" }).steps.at(-1)!.sentence, /, 07 not$/);
  // paced: still no result ahead of the sleeve
  assert.strictEqual(runSteps(miss([idx[0]!]), undefined, { paced: true }).steps.at(-1)!.sentence, "Checked the songs on Spotify");
  assert.strictEqual(andList([]), "");
  assert.strictEqual(andList(["08"]), "08");
  assert.strictEqual(andList(["03", "06", "08"]), "03, 06 and 08");
});

// 2026-11-29, a live run: "Checked every song on Spotify · 0 ms"
test("a duration is never 0 ms or 0.0s: under a millisecond is none, under a tenth is 0.1s", () => {
  assert.strictEqual(stepDuration(0), "");
  assert.strictEqual(stepDuration(0.4), "");
  assert.strictEqual(stepDuration(1), "0.1s");
  assert.strictEqual(stepDuration(12), "0.1s");
  assert.strictEqual(stepDuration(149), "0.1s");
  assert.strictEqual(stepDuration(150), "0.2s");
  assert.strictEqual(stepDuration(64_200), "1:04.2");
  for (const v of [NaN, -5, Infinity, null, undefined, "x"]) assert.doesNotMatch(stepDuration(v), /0 ms|NaN|Infinity/);
});

test("a check answered at once from what was already looked up says so, with no duration", () => {
  const log = play([
    { type: "curating", ...A(0) },
    { type: "round", n: 1, ...A(10) },
    { type: "write", index: 0, artist: "Nick Drake", title: "Pink Moon", ...A(300) },
    { type: "write", index: 1, artist: "Norah Jones", title: "Don't Know Why", ...A(400) },
    { type: "rounded", n: 1, committed: true, ...A(800) },
    { type: "checking", ...A(810) },
    { type: "check", index: 0, resolved: true, ...A(810) },
    { type: "check", index: 1, resolved: true, ...A(810) },
  ]);
  const check = runSteps(finish(log, [], "done", 820)).steps.find((s) => s.key === "check")!;
  // panel round 4: the sentence stays plain; what happened is its own line
  assert.strictEqual(check.sentence, "Checked every song on Spotify");
  assert.ok(!("reused" in check));
  assert.strictEqual(stepDuration(check.ms), "");
  // a check that took time says nothing extra
  const typ = runSteps(finish(typical())).steps.find((s) => s.key === "check")!;
  assert.strictEqual(typ.sentence, "Checked every song on Spotify");
});

// 2026-11-29, a live run: a search for "Nils Frahm" credited with song 01,
// which was Ólafur Arnalds, read as a mistake
test("a song whose artist the query doesn't name says who it is and where it sat in the results", () => {
  const log = play([
    { type: "curating", ...A(0) },
    { type: "round", n: 1, ...A(10) },
    { type: "rounded", n: 1, searches: 1, ...A(200) },
    { type: "search", id: 1, query: "Nils Frahm", ...A(210) },
    searched(1, 500),
    { type: "round", n: 2, ...A(510) },
    { type: "write", index: 0, artist: "Ólafur Arnalds", title: "Saman", ...A(900) },
    { type: "write", index: 1, artist: "Nils Frahm", title: "Says", ...A(1000) },
    { type: "rounded", n: 2, committed: true, ...A(1200) },
  ]);
  const done = finish(log, [
    { index: 0, source: "search", from: [1], hits: [{ id: 1, rank: 4, of: 10 }] },
    { index: 1, source: "search", from: [1], hits: [{ id: 1, rank: 1, of: 10 }] },
  ], "done", 1300);
  const q = runSteps(done).steps.flatMap((s) => s.queries)[0]!;
  const pos = (i: number) => String(i + 1).padStart(2, "0");
  assert.deepStrictEqual(songCredits(q, pos), { word: "songs", nums: ["01", "02"], aside: "01: Ólafur Arnalds, result 4 of 10", asides: ["01: Ólafur Arnalds, result 4 of 10"] });
  // one song: the aside needs no number
  const one = { ...q, songs: [0], strangers: q.strangers.filter((x) => x.index === 0) };
  assert.deepStrictEqual(songCredits(one, pos), { word: "song", nums: ["01"], aside: "Ólafur Arnalds, result 4 of 10", asides: ["Ólafur Arnalds, result 4 of 10"] });
  // the artist named in the query: no aside
  const named = { ...q, songs: [1], strangers: q.strangers.filter((x) => x.index === 1) };
  assert.strictEqual(songCredits(named, pos).aside, null);
});

// 2026-11-30, inspector plan item 4: the visitor's list is what a checker
// reads — no pure-thinking rows, renumbered with no gaps
test("the visitor's list drops the rows that only read and chose what to look up", () => {
  const done = finish(typical(), [
    { index: 0, source: "search", from: [1] },
    { index: 1, source: "search", from: [2] },
  ]);
  const shown = visitorSteps(runSteps(done));
  assert.deepStrictEqual(shown.map((s) => s.sentence), [
    "Turned your prompt into 3 Spotify searches",
    "Ran 1 more Spotify search",
    "Chose the 2 songs and wrote the notes",
    "Checked every song on Spotify",
  ]);
  assert.deepStrictEqual(shown.map((s) => s.n), [1, 2, 3, 4]);
  assert.ok(shown.every((s) => !s.running));
  // "not used" stays on a search that led to no song
  assert.deepStrictEqual(shown[0]!.queries.map((q) => q.note), [null, null, "not used"]);
  // "Thought it over" goes too; the row that wrote stays
  const thought = finish(
    play([
      { type: "round", n: 1, ...A(10) },
      { type: "rounded", n: 1, ...A(500) },
      { type: "round", n: 2, ...A(510) },
      { type: "write", index: 0, artist: "a", title: "b", ...A(900) },
      { type: "rounded", n: 2, committed: true, ...A(1500) },
    ])
  );
  assert.deepStrictEqual(visitorSteps(runSteps(thought)).map((s) => s.sentence), ["Chose the 1 song and wrote the notes"]);
  // a halted run: the cut-off thinking row goes, the halt row stays last
  const stopped = finish(
    play([
      { type: "round", n: 1, ...A(10) },
      { type: "rounded", n: 1, searches: 1, ...A(200) },
      { type: "search", id: 1, query: "a", ...A(210) },
      searched(1, 500),
      { type: "round", n: 2, ...A(520) },
    ]),
    [],
    "stopped",
    11000
  );
  assert.deepStrictEqual(visitorSteps(runSteps(stopped)).map((s) => [s.n, s.sentence]), [
    [1, "Turned your prompt into 1 Spotify search"],
    [null, "Stopped by you at 11.0s"],
  ]);
  // a refine keeps the row that swapped, and its "without a new search" note
  const refine = finish(
    play(
      [
        { type: "round", n: 1, ...A(10) },
        { type: "write", index: 2, artist: "Bonobo", title: "Kiara", ...A(900) },
        { type: "rounded", n: 1, committed: true, ...A(1500) },
      ],
      "refine",
      "more instrumental"
    ),
    [{ index: 2, source: "earlier" }],
    "done",
    1600
  );
  const r = visitorSteps(runSteps(refine));
  assert.deepStrictEqual(r.map((s) => s.sentence), ["Read your note “more instrumental” and swapped 1 song"]);
});

test("live: every moment of a run shows exactly one running row, and none once it ends", () => {
  const events: RunLogEvent[] = [
    { type: "curating", ...A(0) },
    { type: "round", n: 1, ...A(10) },
    { type: "rounded", n: 1, searches: 2, ...A(210) },
    { type: "search", id: 1, query: "Nick Drake", ...A(220) },
    { type: "search", id: 2, query: "pink moon era folk", ...A(225) },
    searched(1, 600),
    searched(2, 700, { cached: true }),
    { type: "round", n: 2, ...A(720) },
    { type: "write", index: 0, artist: "Nick Drake", title: "Pink Moon", ...A(3000) },
    { type: "rounded", n: 2, committed: true, ...A(4800) },
    { type: "checking", ...A(4810) },
    { type: "check", index: 0, resolved: true, ...A(4830) },
  ];
  for (let k = 0; k <= events.length; k++) {
    const log = play(events.slice(0, k));
    const at = (events[k - 1] as { at?: number } | undefined)?.at ?? 0;
    for (const now of [at, at + 5, at + 5000]) {
      const shown = visitorSteps(runSteps(log, now), "Going through what Spotify sent back");
      assert.strictEqual(shown.filter((s) => s.running).length, 1, `prefix ${k}, now ${now}`);
      assert.deepStrictEqual(shown.filter((s) => s.n !== null).map((s) => s.n), shown.filter((s) => s.n !== null).map((_, i) => i + 1));
      for (const s of shown) assert.doesNotMatch(s.sentence, /NaN|undefined|null|Infinity/);
    }
  }
  // the quiet row is kept while it is what is happening now
  const thinking = visitorSteps(runSteps(play(events.slice(0, 2)), 500));
  assert.deepStrictEqual(thinking.map((s) => s.sentence), ["Reading your prompt…"]);
  // in a gap, the wait's own line runs, with its ellipsis; nothing given, a plain one
  const gap = play(events.slice(0, 3));
  assert.strictEqual(visitorSteps(runSteps(gap, 215), "Going through what Spotify sent back").at(-1)!.sentence, "Going through what Spotify sent back…");
  assert.strictEqual(visitorSteps(runSteps(gap, 215)).at(-1)!.sentence, "Working on it…");
  assert.strictEqual(visitorSteps(runSteps(gap, 215), "  ").at(-1)!.sentence, "Working on it…");
  // ended: none running, no made-up row
  const ended = finish(play(events), [{ index: 0, source: "search", from: [1] }], "done", 4900);
  const done = visitorSteps(runSteps(ended), "Going through what Spotify sent back");
  assert.strictEqual(done.filter((s) => s.running).length, 0);
  assert.ok(done.every((s) => s.key !== "now"));
  assert.deepStrictEqual(visitorSteps(runSteps(null)), []);
});

// 2026-11-30, inspector plan item 6: true only as far as the card check in
// server/curator.ts goes (a new mixtape's notes and a replaced song's; a refine's are not checked)
test("the notes line says how far the notes are checked, by the kind of take", () => {
  const done = (kind: RunLog["kind"]) => ({ kind, status: "done" as const });
  assert.strictEqual(
    notesLine(done("make")),
    "Notes are written by the AI. Years, lengths and album positions in them are checked against the Spotify result it cited for that song."
  );
  assert.strictEqual(notesLine(done("refine")), "Notes are written by the AI. On a refine, the facts in the new notes are not checked.");
  assert.strictEqual(
    notesLine(done("replace")),
    "Notes are written by the AI. Years, lengths and album positions in the new one are checked against the Spotify result it cited for that song."
  );
  assert.strictEqual(notesLine({ kind: "make", status: "running" }), null);
  assert.strictEqual(notesLine({ kind: "make", status: "stopped" }), null);
  assert.strictEqual(notesLine({ kind: "make", status: "failed" }), null);
  assert.strictEqual(notesLine(null), null);
  assert.strictEqual(notesLine({ kind: "jam" as never, status: "done" }), null);
});
