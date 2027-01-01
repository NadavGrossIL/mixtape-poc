// The year-fit checker: only open tracks, only years with a source, and
// answers the code grader really reads.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { readJson, writeJson } from "../util.ts";
import { yearFit as codeGrader } from "../graders/code/year-fit.ts";
import { runJudge } from "../graders/judge/run.ts";
import { yearFit } from "../graders/judge/year-fit.ts";
import { fakeClient, fixture, recorded, searched, tempRun } from "./judge.fake.ts";

const eighties = fixture()[2];
const PAGE = "https://example.com/discography";
const lookup = (n: number, year: number | null) => [`eighties#1#${n}`, { artist: eighties.card.tracks[n - 1].artist, title: eighties.card.tracks[n - 1].title, year }];
// MusicBrainz knows track 2, and agrees with Spotify: code settles it
const LOOKUPS = Object.fromEntries([lookup(1, 2011), lookup(2, 1984), lookup(3, null)]);
const answer = (first: object, second: object, urls = [PAGE]) => recorded("record_years", { tracks: [{ track: 1, reasoning: "", ...first }, { track: 2, reasoning: "", ...second }] }, urls);
const evidence = [{ url: PAGE, quote: "single, 1986" }];

function setup(t: any, client: any, lookups: object | null = LOOKUPS, entries?: object[]) {
  const run = tempRun(t, entries);
  const inputs = path.join(run.grades, "inputs");
  fs.mkdirSync(inputs, { recursive: true });
  if (lookups) writeJson(path.join(inputs, "year-fit-lookups.json"), lookups);
  const checksFile = path.join(inputs, "year-fit-checks.json");
  return { checksFile, judge: (more = {}) => runJudge({ judge: yearFit, runDir: run.runDir, out: run.out, client: () => client, log() {}, ...more }) };
}

test("only the tracks code left open, without the era that was asked for", async (t) => {
  const client = fakeClient(answer({ evidence, year: 1986 }, { evidence, year: 1991 }));
  const { judge, checksFile } = setup(t, client);
  const { file } = await judge();
  assert.equal(client.sent.length, 1);
  const text = client.sent[0].messages[0].content;
  assert.ok(text.includes("First Light") && text.includes("Sixth Sense") && !text.includes("Fifth Gear"));
  assert.ok(!/198\d|eighties/.test(text), "knowing the era could bend the answer");
  assert.deepEqual(readJson(file!).results[0].items.map((i: any) => [i.index, i.status, i.year]), [[0, "pass", 1986], [2, "fail", 1991]]);

  // the real test of the format: the code grader settles the card with it
  const checks = readJson(checksFile);
  assert.deepEqual(Object.keys(checks), ["eighties#1#1", "eighties#1#3"]);
  assert.equal(checks["eighties#1#1"].source, PAGE);
  assert.match(checks["eighties#1#1"].by, /^judge claude-opus-5-5, rubric /);
  const grade = codeGrader.grade(eighties, { "year-fit-lookups": LOOKUPS, "year-fit-checks": checks })!;
  assert.equal(grade.status, "fail");
  assert.deepEqual(grade.facts, { tracks: 3, fit: 2, miss: 1, unsure: 0, unsettled: 0, byCode: 1 });
});

test("a year without a source settles nothing, in either direction", async (t) => {
  for (const reply of [answer({ evidence: [], year: 1986 }, { evidence: [], year: 1991 }), answer({ evidence, year: 1986 }, { evidence, year: 1991 }, [])]) {
    const { judge, checksFile } = setup(t, fakeClient(reply));
    const items = readJson((await judge()).file!).results[0].items;
    assert.deepEqual(items.map((i: any) => [i.status, i.year, i.rawYear]), [["unknown", null, 1986], ["unknown", null, 1991]]);
    assert.deepEqual(Object.values(readJson(checksFile)).map((c: any) => [c.verdict, c.fact]), [["unsure", null], ["unsure", null]]);
  }
});

test("a year from a page no search returned is unsure; from results not shown it is kept and marked", async (t) => {
  const both = [{ evidence, year: 1986 }, { evidence, year: 1991 }] as const;
  const other = setup(t, fakeClient(answer(...both, ["https://example.com/other"])));
  const [first] = readJson((await other.judge()).file!).results[0].items;
  assert.deepEqual([first.status, first.rawYear, first.downgraded], ["unknown", 1986, "source-not-returned"]);
  const hidden = setup(t, fakeClient(searched(answer(...both, []))));
  const items = readJson((await hidden.judge()).file!).results[0].items;
  assert.deepEqual(items.map((i: any) => [i.status, i.sourceNotVerifiable]), [["pass", true], ["fail", true]]);
});

test("the saved source is a page the search returned, if there is one", async (t) => {
  const elsewhere = { url: "https://example.com/not-returned", quote: "1986" };
  const sourceOf = async (reply: object) => {
    const { judge, checksFile } = setup(t, fakeClient(reply));
    await judge();
    return readJson(checksFile)["eighties#1#1"].source;
  };
  const first = { evidence: [elsewhere, ...evidence], year: 1986 };
  assert.equal(await sourceOf(answer(first, { evidence, year: 1986 })), PAGE);
  // results not shown: no page is known to be returned, and the year still counts
  assert.equal(await sourceOf(searched(answer(first, { evidence, year: 1986 }, []))), elsewhere.url);
});

test("when a re-recording plays under the plain title, the re-recording is dated", async (t) => {
  const track = { artist: "Ada Moss", title: "First Light", matchedName: "Ada Moss — First Light (Ada's Version)", note: "", shownReleaseDate: "2021-05-01" };
  const entry = { id: "eighties", case: eighties.case, card: { tracks: [track] } };
  const lookups = { "eighties#1#1": { artist: "Ada Moss", title: "First Light", year: 1986 } };
  const client = fakeClient(recorded("record_years", { tracks: [{ track: 1, reasoning: "", evidence, year: 2021 }] }, [PAGE]));
  const { judge, checksFile } = setup(t, client, lookups, [entry]);
  await judge();
  assert.ok(client.sent[0].messages[0].content.includes("First Light (Ada's Version)"));
  const grade = (checks: object) => codeGrader.grade(entry, { "year-fit-lookups": lookups, "year-fit-checks": checks })!;
  assert.deepEqual(grade(readJson(checksFile)).findings.map((f) => f.kind), ["ignored"]);
  // a verdict on the 1986 single says nothing about the 2021 recording
  const single = { artist: "Ada Moss", title: "First Light", verdict: "fit", fact: "a 1986 single", source: PAGE, by: "a person" };
  const [open] = grade({ "eighties#1#1": single }).findings;
  assert.equal(open!.kind, "unsettled");
  assert.match(open!.detail, /MusicBrainz 1986/, "the lookup still goes by the title on the card");
  // a remaster is the same recording, so there the verdict on the single counts
  track.matchedName = "Ada Moss — First Light - 2011 Remaster";
  assert.equal(grade({ "eighties#1#1": single }).status, "pass");
});

test("a saved check names its song, and no longer applies once the card has another", async (t) => {
  const { judge, checksFile } = setup(t, fakeClient(answer({ evidence, year: 1986 }, { evidence, year: 1986 })));
  await judge();
  const checks = readJson(checksFile);
  const { artist, title } = eighties.card.tracks[0];
  assert.deepEqual([checks["eighties#1#1"].artist, checks["eighties#1#1"].title], [artist, title]);
  const inputs = { "year-fit-lookups": LOOKUPS, "year-fit-checks": checks };
  assert.equal(codeGrader.grade(eighties, inputs)!.status, "pass");
  const changed = structuredClone(eighties);
  changed.card.tracks[0].title = "Another Song";
  assert.deepEqual(codeGrader.grade(changed, inputs)!.findings.map((f) => [f.kind, f.track]), [["unsettled", 1]]);
});

test("null and a missing track are unsure", async (t) => {
  const { judge, checksFile } = setup(t, fakeClient(recorded("record_years", { tracks: [{ track: 1, reasoning: "", evidence, year: null }] }, [PAGE])));
  await judge();
  assert.deepEqual(Object.values(readJson(checksFile)).map((c: any) => c.verdict), ["unsure", "unsure"]);
});

test("a person's answer is neither asked again nor replaced", async (t) => {
  const client = fakeClient(recorded("record_years", { tracks: [{ track: 1, reasoning: "", evidence, year: 1986 }] }, [PAGE]));
  const { judge, checksFile } = setup(t, client);
  const mine = { verdict: "miss", fact: "I own the record", source: null, by: "a person" };
  writeJson(checksFile, { "eighties#1#1": mine });
  await judge();
  assert.ok(!client.sent[0].messages[0].content.includes("First Light"));
  assert.deepEqual(readJson(checksFile)["eighties#1#1"], mine);
  assert.equal(readJson(checksFile)["eighties#1#3"].verdict, "fit");
  assert.equal((await judge({ resume: true })).ok, true, "a finished file has nothing left to ask");
  assert.equal(client.sent.length, 1);
  writeJson(checksFile, { "eighties#1#1": mine, "eighties#1#3": mine });
  assert.equal((await judge()).ok, false, "everything is settled: nothing judged");
});

test("a new judging asks again what a judge answered, so a changed rubric can be tried", async (t) => {
  const client = fakeClient(recorded("record_years", { tracks: [] }, [PAGE]), answer({ evidence, year: 1986 }, { evidence, year: 1986 }));
  const { judge, checksFile } = setup(t, client);
  const verdicts = () => Object.values(readJson(checksFile)).map((c: any) => c.verdict);
  await judge();
  assert.deepEqual(verdicts(), ["unsure", "unsure"]);
  await judge({ now: () => new Date(0) });
  assert.deepEqual(verdicts(), ["fit", "fit"]);
});

test("a person's answer written while the judge was busy wins", async (t) => {
  const mine = { verdict: "miss", fact: null, source: null, by: "a person" };
  let file = "";
  const { judge, checksFile } = setup(t, fakeClient(() => {
    writeJson(file, { "eighties#1#1": mine });
    return answer({ evidence, year: 1986 }, { evidence, year: 1986 });
  }));
  file = checksFile;
  await judge();
  assert.deepEqual(readJson(checksFile)["eighties#1#1"], mine);
});

test("the free lookup comes first", async (t) => {
  const { judge } = setup(t, null, null);
  await assert.rejects(judge(), /year-fit-lookup/);
});
