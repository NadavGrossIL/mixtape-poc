// The report: honest counts, no overall score, and only fair comparisons.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readJson, writeJson } from "../util.ts";
import { report } from "../report.ts";
import { reliability, summarizeReliability } from "../graders/code/reliability.ts";
import { summarizeYearFit, yearFit } from "../graders/code/year-fit.ts";
import { agreementFile } from "../graders/human/agreement.ts";

const fixture = () => readJson(path.join(import.meta.dirname, "..", "fixtures", "report.json"));

function setup(t: any, edit: (f: any) => void = () => {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "report-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const data = fixture();
  edit(data);
  for (const name of ["new", "old"]) {
    const { cards, ...files } = data[name];
    for (const dir of ["runs", "grades"]) fs.mkdirSync(path.join(root, dir, name), { recursive: true });
    writeJson(path.join(root, "runs", name, "cards.json"), cards);
    for (const [file, content] of Object.entries(files)) writeJson(path.join(root, "grades", name, file), content);
  }
  const agreement = path.join(root, "agreement");
  fs.mkdirSync(agreement);
  const options = { run: path.join(root, "runs", "new"), grades: path.join(root, "grades"), agreement };
  return { root, agreement, options, old: path.join(root, "runs", "old") };
}
const lineOf = (text: string, name: string) => text.split("\n").find((l) => l.startsWith(`  ${name}:`))!;

test("one line per eval, with counts, traps apart and lost runs beside every score", (t) => {
  const { options } = setup(t);
  const { ok, text } = report(options);
  assert.equal(ok, true);
  const limits = lineOf(text, "limits");
  assert.match(limits, /plain: pass 1 of 2, 50%; fail 1 of 2, 50% \(cards\) \| traps: pass 0 of 1, 0%; unknown 1 of 1, 100%/);
  assert.match(limits, /found: 1 vibe/);
  assert.match(lineOf(text, "jam-notes"), /: clear 1 of 2, 50%; flagged 1 of 2, 50% .*a person decides/);
  for (const name of ["limits", "jam-notes", "note-truth (judge)"]) assert.match(lineOf(text, name), /1 of 4 runs never delivered/);
  assert.match(text, /not judged: request-fit, year-fit/);
  assert.match(text, /No gates set/);
  assert.doesNotMatch(text, /overall/i);
});

test("the latest judging counts, with its causes, its gaps and its standing", (t) => {
  const { options, agreement } = setup(t);
  const line = () => lineOf(report(options).text, "note-truth (judge)");
  assert.match(line(), /pass 1 of 4, 25%; fail 2 of 4, 50%; unknown 1 of 4, 25% \(notes\)/);
  assert.match(line(), /judged 1 of 3 cards, 1 failed/);
  assert.match(line(), /1 invented, 1 repeated Spotify date/);
  assert.match(line(), /1 state no fact — generic 2 of 4, 50%/);
  assert.match(line(), /stopped early: cost limit/);
  assert.match(line(), /advisory, not checked against labels/);

  const measure = { labels: 20, bad: 8, badMissed: 1, badUnknown: 3, good: 11, goodFlagged: 2, goodUnknown: 4, cantTell: 1 };
  writeJson(agreementFile(agreement, "note-truth", { model: "m", rubricHash: "old" }), { measure });
  assert.match(line(), /advisory, not checked/, "labels checked another rubric");
  writeJson(agreementFile(agreement, "note-truth", { model: "m", rubricHash: "abc" }), { measure });
  assert.match(line(), /checked against 20 labels: 1 of 8 bad missed and 3 unknown, 2 of 11 good wrongly flagged and 4 unknown/);
  assert.match(line(), /advisory until the owner decides/);
  assert.doesNotMatch(line(), /one at a time|never judged/);
  writeJson(agreementFile(agreement, "note-truth", { model: "m", rubricHash: "abc" }), { measure, oneAtATime: true, notJudged: ["n01", "n02"] });
  assert.match(line(), /20 labels \(judged one at a time, not a whole card at once; 2 labelled items never judged\): 1 of 8/);
});

test("old and new are compared case by case", (t) => {
  const { options, old } = setup(t);
  const { text } = report({ ...options, old });
  const compared = text.slice(text.indexOf("Compared with old"));
  assert.match(compared, /limits: 2 cases in both\. 1 better, 0 worse, 0 mixed, 1 same/);
  assert.match(compared, /better a: 1 fail -> 1 pass/);
  assert.match(compared, /only graded in the old run: gone \(never delivered in the other\)/);
  assert.match(compared, /jam-notes: the old run has no grades/);
  assert.match(compared, /worse a: 2 pass -> 1 pass, 2 fail, 1 unknown/);
});

test("a fail that became unknown is mixed, not better", (t) => {
  const { options, old } = setup(t, (f) => { f.new["limits.json"].results[1].status = "unknown"; });
  assert.match(report({ ...options, old }).text, /mixed b: 1 fail -> 1 unknown/);
});

test("one pass gained does not hide a fail that became unknown", (t) => {
  const { options, old } = setup(t, (f) => {
    const b = f.old["limits.json"].results[1];
    const { id } = b;
    f.old["limits.json"].results = [{ ...b, id, status: "fail" }, { ...b, id, status: "fail" }];
    f.new["limits.json"].results = [{ ...b, id, status: "pass" }, { ...b, id, status: "unknown" }];
  });
  assert.match(report({ ...options, old }).text, /mixed b: 2 fail -> /);
});

test("code grades from different graders, or unnamed ones, are not compared", (t) => {
  for (const hash of ["c2", undefined]) {
    const { options, old } = setup(t, (f) => {
      f.old["limits.json"].rubricHash = hash;
      if (!hash) delete f.new["limits.json"].rubricHash;
    });
    assert.match(report({ ...options, old }).text, /limits: not comparable/);
  }
});

test("a judging of only the labelled notes is not a score of the run", (t) => {
  const { options } = setup(t, (f) => {
    const judged = f.new["note-truth.judge-2026-02-01.json"];
    for (const k of Object.keys(f.new)) if (k !== "cards") delete f.new[k];
    f.new["note-truth.sheet.judge-2026-03-01.json"] = { ...judged, sheet: "s1" };
  });
  const { ok, text } = report(options);
  assert.equal(ok, false);
  assert.match(text, /not judged: note-truth/);
  assert.match(text, /labelled notes.*not a score/);
  assert.doesNotMatch(text, /pass 1 of 4/);
});

test("sources nobody could verify are reported", (t) => {
  const { options } = setup(t, (f) => { f.new["note-truth.judge-2026-02-01.json"].results[0].items[0].sourceNotVerifiable = true; });
  assert.match(lineOf(report(options).text, "note-truth (judge)"), /1 with a source not verifiable/);
});

test("wrong facts that lost their verdict for lack of a source are reported", (t) => {
  const line = (facts: object[]) => {
    const { options } = setup(t, (f) => { f.new["note-truth.judge-2026-02-01.json"].results[0].items[3].facts = facts; });
    return lineOf(report(options).text, "note-truth (judge)");
  };
  const wrong = { verdict: "unknown", rawVerdict: "wrong", downgraded: "no-evidence" };
  assert.match(line([wrong, wrong, { ...wrong, rawVerdict: "true" }, { verdict: "wrong" }]), /2 facts called wrong without a usable source, counted as unknown/);
  assert.doesNotMatch(line([{ ...wrong, rawVerdict: "true" }]), /called wrong/);
});

test("a card next to an error was never delivered, and failed tries still count", (t) => {
  const { options } = setup(t, (f) => {
    f.new.cards[3] = { id: "gone", error: "quota", card: { tracks: [] } };
    f.new.cards[0].retried = [{ error: "terminated" }];
  });
  assert.match(lineOf(report(options).text, "limits"), /2 of 5 runs never delivered/);
});

test("another rubric or judge is not comparable", (t) => {
  for (const judge of [{ model: "m", rubricHash: "xyz" }, { model: "other", rubricHash: "abc" }]) {
    const { options, old } = setup(t, (f) => { f.old["note-truth.judge-2026-02-01.json"].judge = judge; });
    const { text } = report({ ...options, old });
    assert.match(text, /note-truth \(judge\): not comparable, another grader/);
    assert.doesNotMatch(text, /worse a/);
  }
});

test("a run that measured nothing fails whatever the thresholds say", (t) => {
  const drop = (f: any) => { for (const k of Object.keys(f.new)) if (k !== "cards") delete f.new[k]; };
  const empty = setup(t, drop);
  const thresholds = { report: { "limits.code.passRate": { min: 0.5 } } };
  for (const th of [{}, thresholds]) {
    const { ok, text } = report({ ...empty.options, thresholds: th });
    assert.equal(ok, false);
    assert.match(text, /NOTHING MEASURED/);
  }
  const unknown = setup(t, (f) => {
    const limits = f.new["limits.json"];
    drop(f);
    f.new["limits.json"] = { ...limits, results: [{ id: "a", status: "unknown", findings: [] }] };
  });
  assert.equal(report(unknown.options).ok, false, "all unknown is no measurement");
});

test("only a `report` key sets gates", (t) => {
  const { options } = setup(t);
  assert.match(report({ ...options, thresholds: { aggregate: { "limits.code.passRate": { min: 1 } } } }).text, /No gates set/);
  const broken = report({ ...options, thresholds: { report: { "limits.code.passRate": { min: 0.9 } } } });
  assert.equal(broken.ok, false);
  assert.match(broken.text, /below min 0.9/);
  assert.equal(report({ ...options, thresholds: { report: { "limits.code.passRate": { min: 0.3 } } } }).ok, true);
});

test("reliability and year-fit bring their own numbers, as their graders make them", (t) => {
  const evidence = { searches: [], attempts: [{ attempt: 1, gap: null }], rounds: 1, tokens: { in: 100, out: 50 }, ms: 30000, spotifySearches: 4 };
  const era = { from: 1980, to: 1989 };
  const cards: any[] = [
    { id: "a", era, card: { tracks: [{ artist: "Ada Moss", title: "First Light", shownReleaseDate: "1984" }] }, evidence },
    { id: "gone", error: "terminated", evidence: { ...evidence, attempts: [] } },
  ];
  const inputs = { "year-fit-lookups": { "a#1#1": { artist: "Ada Moss", title: "First Light", year: 1984 } } };
  const { options } = setup(t, (f) => {
    f.new.cards = cards;
    f.new["reliability.json"] = { eval: "reliability", results: cards.map((c) => ({ id: c.id, ...reliability.grade(c)! })), summary: summarizeReliability(cards) };
    f.new["year-fit.json"] = { eval: "year-fit", results: [{ id: "a", ...yearFit.grade(cards[0], inputs)! }], summary: summarizeYearFit(cards, inputs) };
  });
  const { text } = report(options);
  assert.match(lineOf(text, "reliability"), /pass 1 of 2, 50%; fail 1 of 2, 50% \(runs\).*delivered 1 of 2, 50% — first try 1 of 1, 100%.*median 30s.*4 Spotify searches/);
  assert.match(lineOf(text, "year-fit"), /tracks that fit: plain 1 of 1, 100%, traps no data; 0 unsure/);
});

test("a run where no card arrived fails, even if reliability counted it", (t) => {
  const { options } = setup(t, (f) => { f.new.cards = [{ id: "gone", error: "x" }]; });
  const { ok, text } = report(options);
  assert.equal(ok, false);
  assert.match(text, /no card in this run/);
});
