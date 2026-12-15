// reliability: every trial is counted, and the reasons a card was late or
// missing are kept apart.

import test from "node:test";
import assert from "node:assert";
import path from "node:path";
import { reliability, summarizeReliability } from "../graders/code/reliability.ts";
import { readJson } from "../util.ts";

const fixture = () => readJson(path.join(import.meta.dirname, "..", "fixtures", "reliability.json"));
const kinds = (entry: any) => reliability.grade(entry)!.findings.map((f) => f.kind);

test("a card accepted first try passes, and its cost is recorded", () => {
  const got = reliability.grade(fixture().firstTry)!;
  assert.strictEqual(reliability.gradesFailures, true, "or grade.ts never hands over the lost runs");
  assert.strictEqual(got.status, "pass");
  assert.deepStrictEqual(got.findings, []);
  assert.deepStrictEqual(got.facts, {
    delivered: true,
    firstTryAccepted: true,
    attempts: 1,
    rejections: [],
    rounds: 4,
    ms: 40000,
    tokens: { in: 20000, out: 1500 },
    spotifySearches: 8,
    error: null,
    errorClass: null,
  });
});

test("each way to fail has its own kind", () => {
  const f = fixture();
  for (const name of ["secondTry", "neverDelivered", "rejectedThenLost", "quota"]) {
    assert.strictEqual(reliability.grade(f[name])!.status, "fail", name);
  }
  assert.deepStrictEqual(kinds(f.secondTry), ["first-try-rejected"]);
  assert.deepStrictEqual(kinds(f.neverDelivered), ["never-delivered"]);
  assert.deepStrictEqual(kinds(f.quota), ["spotify-quota"]);
  // Real: run 2026-08-17T10-21 trial 2. The rejection must not vanish
  // because the connection then dropped.
  assert.deepStrictEqual(kinds(f.rejectedThenLost), ["never-delivered"]);
  const lost = reliability.grade(f.rejectedThenLost)!;
  assert.deepStrictEqual(lost.facts!.rejections, ["only 1 of the 8 track slots were filled in"]);
  assert.match(lost.findings[0]!.detail, /1 delivery.*TypeError/);
});

test("the error's class is kept beside its message", () => {
  const got = reliability.grade(fixture().neverDelivered)!;
  assert.strictEqual(got.facts!.errorClass, "TypeError");
  assert.strictEqual(got.findings[0]!.text, "terminated");
});

test("the quota is recognised by the error alone, after the searches are done", () => {
  const { quota } = fixture();
  quota.evidence.searches = [];
  assert.deepStrictEqual(kinds(quota), ["spotify-quota"]);
});

test("the quota is recognised by a refused search alone, whatever the error says", () => {
  const { quota } = fixture();
  quota.error = "the curator never delivered a card";
  assert.deepStrictEqual(kinds(quota), ["spotify-quota"]);
});

test("a card with no delivery on record is unknown, never a pass", () => {
  const { firstTry } = fixture();
  firstTry.evidence.attempts = [];
  assert.strictEqual(reliability.grade(firstTry)!.status, "unknown");
  assert.deepStrictEqual(kinds(firstTry), ["no-attempt-recorded"]);
});

test("a run saved without evidence is not graded, but it is counted", () => {
  const { old } = fixture();
  assert.strictEqual(reliability.grade(old), null);
  const s = summarizeReliability([old]);
  assert.strictEqual(s.all.noEvidence, 1);
  assert.strictEqual(s.all.passed.text, "no data");
});

test("the summary counts every trial, with the lost ones beside the first-try rate", () => {
  const f = fixture();
  const s = summarizeReliability([f.firstTry, f.secondTry, f.neverDelivered, f.rejectedThenLost, f.quota]).all;
  assert.strictEqual(s.trials, 5);
  assert.strictEqual(s.passed.text, "1 of 5");
  assert.strictEqual(s.delivered.text, "2 of 5");
  assert.strictEqual(s.neverDelivered.text, "2 of 5");
  assert.strictEqual(s.spotifyQuota.text, "1 of 5");
  // only 3 trials ever handed in a card; a dropped connection is not a
  // rejected card
  assert.deepStrictEqual(s.firstTryAccepted, { count: 1, of: 3, rate: 0.3333, text: "1 of 3" });
});

// Run 2026-11-20T10-29: 3 of 6 trials never delivered, and the old headline
// read 100%.
test("half the runs lost cannot read as 100%", () => {
  const { firstTry, neverDelivered } = fixture();
  const s = summarizeReliability([firstTry, firstTry, firstTry, neverDelivered, neverDelivered, neverDelivered]).all;
  assert.strictEqual(s.passed.text, "3 of 6");
  assert.strictEqual(s.neverDelivered.text, "3 of 6");
  assert.strictEqual(s.firstTryAccepted.text, "3 of 3");
});

test("nothing delivered is no data for the first-try rate, not 0%", () => {
  const { neverDelivered } = fixture();
  const s = summarizeReliability([neverDelivered, neverDelivered]).all;
  assert.deepStrictEqual(s.firstTryAccepted, { count: 0, of: 0, rate: null, text: "no data" });
  assert.strictEqual(s.neverDelivered.text, "2 of 2");
  const empty = summarizeReliability([]).all;
  assert.strictEqual(empty.passed.rate, null);
  assert.strictEqual(empty.ms, null);
  assert.strictEqual(empty.meanTokens, null);
  assert.strictEqual(empty.meanSearches, null);
});

test("pass@k and pass^k per case: lost runs count, quota stops don't", () => {
  const f = fixture();
  const entries = [f.firstTry, f.secondTry, { ...f.firstTry, id: "rap" }, f.neverDelivered, f.quota];
  assert.deepStrictEqual(summarizeReliability(entries).all.cases, [
    { id: "soul", action: "new", passed: { count: 1, of: 2, rate: 0.5, text: "1 of 2" }, spotifyQuota: 0, k: 2, passAtK: 1, passHatK: 0 },
    { id: "rap", action: "new", passed: { count: 1, of: 2, rate: 0.5, text: "1 of 2" }, spotifyQuota: 1, k: 2, passAtK: 1, passHatK: 0 },
  ]);
  const only = summarizeReliability([f.quota]).all.cases[0]!;
  assert.deepStrictEqual([only.k, only.passAtK, only.passHatK, only.passed.text], [0, null, null, "no data"]);
});

test("k can be set, to compare runs with different trial counts", () => {
  const { firstTry, secondTry } = fixture();
  const [c] = summarizeReliability([firstTry, firstTry, secondTry], 2).all.cases;
  // C(2,2)/C(3,2): the chance that two trials in a row both pass
  assert.deepStrictEqual([c!.k, c!.passAtK, c!.passHatK], [2, 1, 0.3333]);
});

test("time and cost span the lost runs too, but not a quota stop", () => {
  const f = fixture();
  const s = summarizeReliability([f.firstTry, f.secondTry, f.neverDelivered, f.quota]).all;
  assert.deepStrictEqual(s.ms, { median: 60000, max: 600000 });
  assert.deepStrictEqual(s.meanTokens, { in: 20000, out: 1500 });
  assert.strictEqual(s.meanSearches, 7);
  assert.strictEqual(summarizeReliability([f.firstTry, f.secondTry]).all.ms!.median, 50000);
});

test("every rejection and every error is listed with its count", () => {
  const f = fixture();
  const s = summarizeReliability([f.secondTry, f.secondTry, f.rejectedThenLost, f.neverDelivered]).all;
  assert.deepStrictEqual(s.rejections, {
    noteFacts: 2,
    card: 1,
    reasons: { [f.secondTry.evidence.attempts[0].gap]: 2, "only 1 of the 8 track slots were filled in": 1 },
  });
  assert.deepStrictEqual(s.errors, { "TypeError: terminated": 2 });
});

test("new, refine and replace are reported apart", () => {
  const { firstTry, secondTry, neverDelivered } = fixture();
  const s = summarizeReliability([firstTry, { ...secondTry, action: "refine" }, { ...neverDelivered, action: "replace" }]);
  assert.deepStrictEqual([s.all.trials, s.new.trials, s.refine.trials, s.replace.trials], [3, 1, 1, 1]);
  assert.strictEqual(s.new.passed.text, "1 of 1");
  assert.strictEqual(s.replace.neverDelivered.text, "1 of 1");
  assert.strictEqual(summarizeReliability([firstTry]).replace.passed.text, "no data");
});
