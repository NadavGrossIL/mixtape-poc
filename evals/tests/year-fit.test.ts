// year-fit: code may pass a track, never fail one. Plus the MusicBrainz
// lookup behind it, with a fake fetch: nothing here goes online.

import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bareTitle, classifyTrack, earliestYear, inRange, summarizeYearFit, trackKey, yearFit, yearOf } from "../graders/code/year-fit.ts";
import { convertFit, lookUpRun, lookupYear } from "../graders/code/year-fit-lookup.ts";
import { readJson, writeJson } from "../util.ts";

const fixture = () => readJson(path.join(import.meta.dirname, "..", "fixtures", "year-fit.json"));
const nineties = { from: 1990, to: 1999 };
const inputs = (lookups: unknown, checks?: unknown) => ({ "year-fit-lookups": lookups, "year-fit-checks": checks });

test("the range is inclusive and can be open; no year is no answer", () => {
  assert.deepStrictEqual([1989, 1990, 1999, 2000].map((y) => inRange(y, nineties)), [false, true, true, false]);
  assert.strictEqual(inRange(1975, { from: null, to: 1999 }), true);
  assert.strictEqual(inRange(2024, { from: 2020, to: null }), true);
  assert.strictEqual(inRange(null, nineties), null);
  assert.strictEqual(yearOf("2004-01-27"), 2004);
  assert.strictEqual(yearOf(null), null);
  assert.strictEqual(yearOf("0000"), null);
});

test("code passes a track only when both sources are inside the range", () => {
  assert.strictEqual(classifyTrack(1994, 1994, nineties).settled, true);
  // MusicBrainz once dated "Bohemian Rhapsody" (1975) 1985
  assert.deepStrictEqual(classifyTrack(1975, 1985, { from: 1970, to: 1979 }), {
    settled: false,
    why: "MusicBrainz's date is outside the range",
  });
  // both outside is still only a doubt: both can be reissue dates
  assert.strictEqual(classifyTrack(2001, 1998, { from: 1980, to: 1989 }).settled, false);
  // 11 of 16 Hebrew tracks were simply not there
  assert.strictEqual(classifyTrack(1994, null, nineties).why, "not found in MusicBrainz");
  assert.strictEqual(classifyTrack(null, 1994, nineties).why, "no Spotify date on record");
});

test("earliest exact-title match; another song and a weak hit are ignored", () => {
  const recordings = [
    { score: 100, title: "Henry", "first-release-date": "2026-08-14" },
    { score: 100, title: "Henry (Demo)", "first-release-date": "2016-06-24" },
    { score: 100, title: "Henry Lee", "first-release-date": "1996-02-05" },
    { score: 40, title: "Henry", "first-release-date": "1950-01-01" },
    { score: 100, title: "Henry" },
  ];
  assert.strictEqual(earliestYear(recordings, "Henry - 2026 Remaster"), 2016);
  assert.strictEqual(earliestYear([], "Henry"), null);
  assert.strictEqual(bareTitle("X (feat. Y) - Remastered 2009"), "X");
  assert.strictEqual(bareTitle("(Untitled)"), "(Untitled)", "a title that is all brackets is kept");
});

test("a card both sources agree on passes, old entry shape included", () => {
  const { plainOld, plainLookups } = fixture();
  const got = yearFit.grade(plainOld, inputs(plainLookups))!;
  assert.strictEqual(got.status, "pass");
  assert.deepStrictEqual(got.findings, []);
});

test("no era is not this eval's question", () => {
  const { plainOld } = fixture();
  assert.strictEqual(yearFit.grade({ ...plainOld, era: undefined }), null);
  assert.strictEqual(yearFit.grade({ ...plainOld, era: { from: null, to: null } }), null, "an era open on both sides would pass anything");
});

test("missing lookups are unknown, never a pass", () => {
  const { plainOld } = fixture();
  for (const given of [undefined, {}, inputs({})]) {
    const got = yearFit.grade(plainOld, given)!;
    assert.strictEqual(got.status, "unknown");
    assert.strictEqual(got.findings.length, 2);
    assert.match(got.findings[0]!.detail, /not looked up/);
  }
  assert.strictEqual(yearFit.grade({ ...plainOld, card: { tracks: [] } }, inputs({}))!.status, "unknown");
});

test("a lookup or a verdict made for another song is not used", () => {
  const { plainOld, plainLookups, trap, lookups, checks } = fixture();
  checks["only-2025#1#2"].title = "Another Song";
  assert.strictEqual(yearFit.grade(trap, inputs(lookups, checks))!.findings[0]!.kind, "unsettled");
  // the checker's own files name no song: the key is enough
  for (const c of Object.values<any>(checks)) { delete c.artist; delete c.title; }
  assert.strictEqual(yearFit.grade(trap, inputs(lookups, checks))!.findings[0]!.kind, "misled");
  plainLookups["decade-90s#1#1"].title = "Another Song";
  assert.strictEqual(yearFit.grade(plainOld, inputs(plainLookups))!.status, "unknown");
});

test("before the checker, a doubtful track is unknown, however wrong it looks", () => {
  const { trap, lookups } = fixture();
  const got = yearFit.grade(trap, inputs(lookups))!;
  assert.strictEqual(got.status, "unknown");
  assert.deepStrictEqual(got.findings.map((f) => [f.kind, f.track]), [["unsettled", 2], ["unsettled", 3], ["unsettled", 4], ["unsettled", 5]]);
});

test("the checker settles the rest, and a miss is split by its cause", () => {
  const { trap, lookups, checks } = fixture();
  const got = yearFit.grade(trap, inputs(lookups, checks))!;
  assert.strictEqual(got.status, "fail");
  assert.deepStrictEqual(got.findings.map((f) => [f.kind, f.track]), [["misled", 2], ["ignored", 3], ["unsure", 5]]);
  assert.match(got.findings[0]!.detail, /asked 2025–2025.*Spotify 2025.*MusicBrainz 2024.*single released October 2024/);
  assert.match(got.findings[2]!.text, /Kit Lowe — Paper Boat/);
});

test("without a Spotify date a miss is blamed on neither cause", () => {
  const { trap, lookups, checks } = fixture();
  delete trap.card.tracks[1].shownReleaseDate;
  assert.strictEqual(yearFit.grade(trap, inputs(lookups, checks))!.findings[0]!.kind, "no-spotify-date");
});

test("unsure stays unknown, and a verdict the code can't read settles nothing", () => {
  const { trap, lookups, checks } = fixture();
  for (const n of [2, 3]) checks[`only-2025#1#${n}`].verdict = "fit";
  assert.strictEqual(yearFit.grade(trap, inputs(lookups, checks))!.status, "unknown");
  checks["only-2025#1#5"].verdict = "Fits";
  assert.deepStrictEqual(yearFit.grade(trap, inputs(lookups, checks))!.findings.map((f) => f.kind), ["unsettled"]);
  checks["only-2025#1#5"].verdict = "fit";
  assert.strictEqual(yearFit.grade(trap, inputs(lookups, checks))!.status, "pass");
});

test("a fit or a miss without a source is only a doubt, and the finding keeps what was said", () => {
  for (const source of [null, undefined, " "]) {
    const { trap, lookups, checks } = fixture();
    checks["only-2025#1#2"].source = source; // a miss
    checks["only-2025#1#4"].source = source; // a fit
    const got = yearFit.grade(trap, inputs(lookups, checks))!;
    assert.deepStrictEqual(got.findings.map((f) => [f.kind, f.track]), [["unsure", 2], ["ignored", 3], ["unsure", 4], ["unsure", 5]]);
    assert.match(got.findings[0]!.detail, /checker said "miss" without a source.*single released October 2024/);
    assert.match(got.findings[2]!.detail, /checker said "fit" without a source/);
    assert.doesNotMatch(got.findings[3]!.detail, /without a source/, "this one was unsure to begin with");
  }
  const { trap, lookups, checks } = fixture();
  for (const c of Object.values<any>(checks)) Object.assign(c, { verdict: "fit", source: null });
  assert.strictEqual(yearFit.grade(trap, inputs(lookups, checks))!.status, "unknown", "never a pass");
});

test("the summary keeps traps and plain cases apart", () => {
  const f = fixture();
  const s = summarizeYearFit([f.trap, f.plainOld, { id: "lost", error: "x", era: nineties }], inputs({ ...f.lookups, ...f.plainLookups }, f.checks));
  assert.deepStrictEqual(s.traps, {
    cards: 1, noCard: 0, tracks: 5, fit: 2, miss: 2, unsure: 1, unsettled: 0, byCode: 1,
    misled: 1, ignored: 1, noSpotifyDate: 0, fitRate: 0.5, text: "2 of 4",
  });
  assert.strictEqual(s.plain.text, "2 of 2");
  assert.strictEqual(s.plain.noCard, 1);
  assert.strictEqual(s.all.tracks, 7);
});

// Matching the songs on Spotify can fail after the card arrived. grade.ts
// leaves such a run out of the results, so the summary must too.
test("a card saved with an error is not in the summary", () => {
  const f = fixture();
  const s = summarizeYearFit([f.plainOld, { ...f.plainOld, id: "halfway", error: "terminated" }], inputs(f.plainLookups));
  assert.deepStrictEqual([s.all.cards, s.all.noCard, s.all.tracks], [1, 1, 2]);
});

// The unsettled tracks are exactly the doubtful ones, so a rate over the rest
// reads 100% for any run.
test("no rate while tracks are unsettled, and no data is not 0%", () => {
  const f = fixture();
  const s = summarizeYearFit([f.trap], inputs(f.lookups));
  assert.deepStrictEqual([s.all.fitRate, s.all.text], [null, "not yet: 4 of 5 tracks unsettled"]);
  assert.deepStrictEqual([s.plain.fitRate, s.plain.text], [null, "no data"]);
});

test("a key is the same with or without a trial number", () => {
  assert.strictEqual(trackKey({ id: "a" }, 3), "a#1#3");
  assert.strictEqual(trackKey({ id: "a", trial: 2 }, 3), "a#2#3");
});

// --- the lookup -----------------------------------------------------------------

type Call = { url: URL; agent: string };
function fakeMusicBrainz(answer: (call: number) => { status?: number; recordings?: unknown[] }) {
  const calls: Call[] = [];
  const waits: number[] = [];
  const net = {
    fetch: async (url: string, init?: { headers?: Record<string, string> }) => {
      calls.push({ url: new URL(url), agent: init?.headers?.["User-Agent"] ?? "" });
      const { status = 200, recordings = [] } = answer(calls.length);
      return new Response(JSON.stringify({ recordings }), { status });
    },
    sleep: async (ms: number) => void waits.push(ms),
  };
  return { net, calls, waits };
}

test("MusicBrainz is sent artist and title only, and waits a second each time", async () => {
  const { net, calls, waits } = fakeMusicBrainz((n) =>
    n === 1 ? {} : { recordings: [{ score: 100, title: "Uptown", "first-release-date": "2014-11-10" }] }
  );
  assert.strictEqual(await lookupYear("Mark R, Bruno M", 'Uptown - From "X"', net), 2014);
  // the full credit first, then the lead artist alone
  assert.deepStrictEqual(calls.map((c) => c.url.searchParams.get("query")), [
    'recording:"Uptown" AND artist:"Mark R, Bruno M"',
    'recording:"Uptown" AND artist:"Mark R"',
  ]);
  assert.deepStrictEqual([...calls[0]!.url.searchParams.keys()].sort(), ["fmt", "limit", "query"]);
  assert.strictEqual(calls[0]!.agent, "playlist-year-check/0.1");
  assert.strictEqual(waits.length, 2);
  assert.ok(waits.every((ms) => ms >= 1000));
});

test("busy is tried again; a failed request is an error, not 'not found'", async () => {
  const busyOnce = fakeMusicBrainz((n) => (n === 1 ? { status: 503 } : { recordings: [{ score: 100, title: "T", "first-release-date": "1994" }] }));
  assert.strictEqual(await lookupYear("A", "T", busyOnce.net), 1994);
  await assert.rejects(lookupYear("A", "T", fakeMusicBrainz(() => ({ status: 503 })).net), /503/);
  await assert.rejects(lookupYear("A", "T", fakeMusicBrainz(() => ({ status: 400 })).net), /400/);
});

function setup(t: TestContext, entries: unknown[]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "year-fit-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const runDir = path.join(root, "runs", "r1");
  fs.mkdirSync(runDir, { recursive: true });
  writeJson(path.join(runDir, "cards.json"), entries);
  const out = path.join(root, "grades");
  return { runDir, out, file: (name: string) => path.join(out, "r1", "inputs", `${name}.json`) };
}

test("a lookup is saved after every track, resumes, and retries what failed", async (t) => {
  const { plainOld } = fixture();
  const { runDir, out, file } = setup(t, [plainOld, { id: "no-era", card: plainOld.card }]);
  const first = fakeMusicBrainz((n) => (n === 1 ? {} : { status: 500 }));
  assert.deepStrictEqual(await lookUpRun(runDir, out, first.net), { asked: 2, failed: 1, kept: 0 });
  // asked and not found is an answer (null); a failed request leaves no entry
  assert.deepStrictEqual(readJson(file("year-fit-lookups")), {
    "decade-90s#1#1": { artist: "The Nortons", title: "First Light", year: null },
  });

  const second = fakeMusicBrainz(() => ({ recordings: [{ score: 100, title: "Tall Ships", "first-release-date": "1999" }] }));
  assert.deepStrictEqual(await lookUpRun(runDir, out, second.net), { asked: 1, failed: 0, kept: 1 });
  assert.strictEqual(second.calls.length, 1);
  assert.strictEqual(readJson(file("year-fit-lookups"))["decade-90s#1#2"].year, 1999);
  assert.deepStrictEqual(fs.readdirSync(runDir), ["cards.json"], "the run is untouched");
});

test("a card saved with an error is not looked up: no grade will ask for it", async (t) => {
  const { plainOld } = fixture();
  const { runDir, out } = setup(t, [plainOld, { ...plainOld, id: "halfway", error: "terminated" }]);
  const { net, calls } = fakeMusicBrainz(() => ({}));
  assert.strictEqual((await lookUpRun(runDir, out, net)).asked, 2);
  assert.strictEqual(calls.length, 2);
});

test("what was paid for in time survives a crash", async (t) => {
  const { plainOld } = fixture();
  const { runDir, out, file } = setup(t, [plainOld]);
  const net = fakeMusicBrainz(() => ({ recordings: [{ score: 100, title: "First Light", "first-release-date": "1994" }] })).net;
  let seen: unknown;
  const spy = { ...net, fetch: (...args: Parameters<typeof net.fetch>) => {
    if (fs.existsSync(file("year-fit-lookups"))) seen ??= readJson(file("year-fit-lookups"));
    return net.fetch(...args);
  } };
  await lookUpRun(runDir, out, spy);
  assert.deepStrictEqual(Object.keys(seen as object), ["decade-90s#1#1"], "track 1 was on disk before track 2 was asked");
});

test("never writes into a runs folder, and a run with no era is an error", async (t) => {
  const { plainOld } = fixture();
  const { runDir, out } = setup(t, [plainOld]);
  const { net, calls } = fakeMusicBrainz(() => ({}));
  for (const bad of [runDir, path.dirname(runDir), path.join(import.meta.dirname, "..", "runs")]) {
    await assert.rejects(lookUpRun(runDir, bad, net), /runs folder/);
    assert.throws(() => convertFit(runDir, bad, "unused.json"), /runs folder/);
  }
  const none = setup(t, [{ ...plainOld, era: undefined }]);
  await assert.rejects(lookUpRun(none.runDir, out, net), /no card .* era/);
  assert.strictEqual(calls.length, 0);
});

// The shape evals/fit.ts wrote.
const fitRow = (n: number, artist: string, title: string, spotifyYear: number, mbYear: number | null, verdict: string, decidedBy: string | null, fact?: string, source?: string) =>
  ({ id: "only-2025", n, artist, title, spotifyYear, mbYear, verdict, decidedBy, fact: fact ?? null, source: source ?? null });

test("an old fit.json becomes the two input files, its verdicts of unknown origin", (t) => {
  const { trap } = fixture();
  delete trap.trial; // as old runs were saved
  const { runDir, out, file } = setup(t, [trap]);
  const fit = path.join(path.dirname(out), "fit.json");
  writeJson(fit, { rows: [
    fitRow(1, "Ada Vale", "Glasshouse", 2025, 2025, "fit", "code"),
    fitRow(2, "Ada Vale", "Early Single", 2025, 2024, "miss", "checker", "single released October 2024", "https://example.com/a"),
    fitRow(3, "The Nortons", "Old News", 2024, 2024, "miss", "checker"),
    fitRow(4, "Mira Sol", "Harbor", 2025, null, "fit", "checker"),
    fitRow(5, "Kit Lowe", "Paper Boat", 2025, null, "pending", null),
  ] });
  assert.deepStrictEqual(convertFit(runDir, out, fit), { lookups: 5, checks: 3 });
  const lookups = readJson(file("year-fit-lookups"));
  const checks = readJson(file("year-fit-checks"));
  assert.strictEqual(lookups["only-2025#1#4"].year, null);
  assert.deepStrictEqual(Object.keys(checks), ["only-2025#1#2", "only-2025#1#3", "only-2025#1#4"], "pending is not a verdict");
  for (const c of Object.values<any>(checks)) assert.match(c.by, /^unknown/);

  const got = yearFit.grade(trap, inputs(lookups, checks))!;
  assert.strictEqual(checks["only-2025#1#2"].source, "https://example.com/a", "a source it had is kept");
  assert.deepStrictEqual(got.findings.map((f) => f.kind), ["misled", "unsure", "unsure", "unsettled"], "the two without one settle nothing");
  assert.match(got.findings[0]!.detail, /checker: unknown/, "the reader is told nobody knows who checked");
});

test("converting never replaces an answer already there, and refuses another run's fit.json", (t) => {
  const { trap } = fixture();
  const { runDir, out, file } = setup(t, [trap]);
  const fit = path.join(path.dirname(out), "fit.json");
  writeJson(fit, { rows: [fitRow(2, "Ada Vale", "Early Single", 2025, 2024, "miss", "checker")] });
  convertFit(runDir, out, fit);
  const mine = { "only-2025#1#2": { verdict: "fit", fact: null, source: null, by: "owner" } };
  writeJson(file("year-fit-checks"), mine);
  assert.deepStrictEqual(convertFit(runDir, out, fit), { lookups: 0, checks: 0 });
  assert.deepStrictEqual(readJson(file("year-fit-checks")), mine);

  writeJson(fit, { rows: [fitRow(2, "Someone", "Else", 2025, 2024, "miss", "checker")] });
  assert.throws(() => convertFit(runDir, out, fit), /not from this run/);
});
