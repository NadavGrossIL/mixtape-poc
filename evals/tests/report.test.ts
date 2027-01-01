// The report: honest counts, no overall score, and only fair comparisons.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readJson, writeJson } from "../util.ts";
import { gradeRuns } from "../grade.ts";
import { report } from "../report.ts";
import { reliability, summarizeReliability } from "../graders/code/reliability.ts";
import { summarizeYearFit, yearFit } from "../graders/code/year-fit.ts";
import { agreementFile } from "../graders/human/agreement.ts";
import type { SavedEntry } from "../graders/types.ts";
import type { Rule } from "../metrics.ts";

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
  const options = { run: path.join(root, "runs", "new"), grades: path.join(root, "grades"), agreement, graders: "c1" };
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
  writeJson(agreementFile(agreement, "note-truth", { model: "m", rubricHash: "abc" }), { measure: { ...measure, noRows: 20 } });
  assert.match(line(), /20 labels \(20 of 20 had no saved rows: trusting a Spotify row was not checked\): 1 of 8/);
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

test("a flag that became a fail is worse, and the other way round is better", (t) => {
  const { options, old } = setup(t, (f) => {
    const card = (id: string, status: string) => ({ id, status, findings: [] });
    f.old["limits.json"].results = [card("a", "flagged"), card("b", "fail"), card("gone", "pass")];
    f.new["limits.json"].results = [card("a", "fail"), card("b", "flagged"), card("t", "pass")];
  });
  const { text } = report({ ...options, old });
  assert.match(text, /worse a: 1 flagged -> 1 fail/);
  assert.match(text, /better b: 1 fail -> 1 flagged/);
});

test("a change seen in one trial is marked as maybe noise", (t) => {
  const compared = (then: number, now = then) => {
    const { options, old } = setup(t, (f) => {
      const trials = (n: number, one: object) => Array.from({ length: n }, (_, i) => ({ ...one, trial: i + 1 }));
      for (const [run, n, status] of [[f.old, then, "pass"], [f.new, now, "fail"]] as const) {
        run["limits.json"].results = trials(n, { id: "a", status, findings: [] });
        const judged = run["note-truth.judge-2026-02-01.json"];
        judged.results = trials(n, judged.results[0]);
      }
    });
    return report({ ...options, old }).text;
  };
  assert.match(compared(1), /worse a: 1 pass -> 1 fail \(one trial: may be noise\)/);
  assert.match(compared(1), /worse a: 2 pass -> 1 pass, 2 fail, 1 unknown \(one trial/, "notes of one card are one trial");
  assert.match(compared(1, 2), /worse a: 1 pass -> 2 fail \(one trial/);
  assert.match(compared(2), /worse a: 2 pass -> 2 fail$/m);
  assert.match(compared(2), /worse a: 4 pass -> 2 pass, 4 fail, 2 unknown$/m);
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

test("facts that a saved Spotify row contradicts, and that did not fail, are reported", (t) => {
  const line = (facts: object[]) => {
    const { options } = setup(t, (f) => { f.new["note-truth.judge-2026-02-01.json"].results[0].items[0].facts = facts; });
    return lineOf(report(options).text, "note-truth (judge)");
  };
  const fact = { kind: "other", rowVerdict: "contradicted", verdict: "true" };
  assert.match(line([fact, { ...fact, verdict: "unknown" }]), /2 facts contradicted by a saved Spotify row but not failed: check them by hand/);
  const elsewhere = [
    { ...fact, verdict: "wrong" }, // failed the note
    { ...fact, verdict: "unknown", rawVerdict: "wrong", downgraded: "no-evidence" }, // in the count above this one
    { ...fact, kind: "release-date" }, // a row often has a reissue's date
    { ...fact, rowVerdict: "supported" },
  ];
  assert.doesNotMatch(line(elsewhere), /contradicted/);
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
    f.new["limits.json"] = { ...limits, results: ["a", "b", "t"].map((id) => ({ id, status: "unknown", findings: [] })) };
  });
  const { ok, text } = report(unknown.options);
  assert.equal(ok, false, "all unknown is no measurement");
  assert.match(text, /NOTHING MEASURED/);
});

test("a run that was cut short is incomplete, whatever its gates say", (t) => {
  const { root, options } = setup(t);
  const thresholds = { report: { "limits.code.fail": { max: 1 } } };
  const planFor = (trials: number) => writeJson(path.join(root, "runs", "new", "plan.json"), { trials, cases: ["a", "b", "t", "gone"].map((id) => ({ id })) });
  planFor(1);
  assert.equal(report({ ...options, thresholds }).ok, true, "a run that ended in an error was made");

  planFor(2);
  writeJson(path.join(root, "runs", "new", "run.json"), { stopped: "search cap" });
  const { ok, text } = report({ ...options, thresholds });
  assert.equal(ok, false);
  assert.match(text, /^INCOMPLETE: 4 of 8 planned runs were not made \(search cap\)/m);
});

test("grades from before --resume finished the run are out of date", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "report-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const run = path.join(root, "runs", "r");
  const grades = path.join(root, "grades");
  fs.mkdirSync(run, { recursive: true });
  const evidence = { searches: [], attempts: [], rounds: 1, tokens: { in: 1, out: 1 }, ms: 1, spotifySearches: 0 };
  const card = { title: "Slow Coffee", vibe: "for a window with rain on it", tracks: [] };
  const lost = { id: "b", trial: 1, error: "terminated", evidence };
  const save = (entries: unknown[]) => writeJson(path.join(run, "cards.json"), entries);
  const read = () => report({ run, grades });
  const saved = [{ id: "a", trial: 1, card, evidence }, lost];
  save(saved);
  gradeRuns([run], grades);
  // a person's file has no list of the cases it doesn't ask about
  writeJson(path.join(grades, "r", "replace-fit.json"), { eval: "replace-fit", grader: "person", noCard: [], unread: [], results: [{ id: "a", trial: 1, status: "pass", findings: [] }] });
  assert.doesNotMatch(read().text, /OUT OF DATE/);

  const { error, evidence: _, ...b } = lost;
  const resumed = {
    "an error became a card": [saved[0], { ...b, card, evidence, retried: [{ error, evidence }] }],
    "another trial of a graded case": [...saved, { id: "a", trial: 2, card, evidence }],
  };
  for (const [what, entries] of Object.entries(resumed)) {
    save(entries);
    const { ok, text } = read();
    assert.equal(ok, false, what);
    assert.match(text, /^OUT OF DATE: .*limits.*reliability.* graded before the run or the graders changed/m, what);
    gradeRuns([run], grades);
    assert.doesNotMatch(read().text, /OUT OF DATE/, what);
    save(saved);
    gradeRuns([run], grades);
  }
});

test("grades by an older version of the graders are out of date", (t) => {
  const { options } = setup(t, (f) => { f.new["limits.json"].rubricHash = "c0"; });
  const { ok, text } = report(options);
  assert.equal(ok, false);
  assert.match(text, /^OUT OF DATE: limits graded before the run or the graders changed/m);
});

test("a comparison says so when the older run is unfinished or out of date", (t) => {
  const { root, options, old } = setup(t, (f) => { f.old["limits.json"].rubricHash = "c0"; });
  assert.match(report({ ...options, old }).text, /^Compared with old:\n {2}OUT OF DATE: limits graded before/m);

  writeJson(path.join(root, "runs", "old", "plan.json"), { trials: 9, cases: [{ id: "a" }] });
  const { ok, text } = report({ ...options, old });
  assert.match(text, /^Compared with old:\n {2}INCOMPLETE: \d of 9 planned runs were not made\..*\n {2}OUT OF DATE: limits/m);
  assert.equal(ok, true, "the exit code is about the new run");
});

test("a gate on an eval that decided nothing has no data, and is not called met", (t) => {
  const { options } = setup(t, (f) => { for (const r of f.new["limits.json"].results) r.status = "unknown"; });
  const { ok, text } = report({ ...options, thresholds: { report: { "limits.code.fail": { max: 0 }, "limits.code.passRate": { min: 0.5 }, "jam-notes.code.fail": { max: 0 } } } });
  assert.equal(ok, true, "nothing to measure is not a broken gate");
  assert.match(text, /– limits\.code\.fail /);
  assert.match(text, /✓ jam-notes\.code\.fail +0 /, "a flag is an answer: code found nothing it is sure of");
  assert.match(text, /^  1 met, 2 skipped \(no data\)$/m);
});

test("a gate can count mixtapes that never arrived, apart from cards fixed on the way", (t) => {
  const evidence = { searches: [], attempts: [{ attempt: 1, gap: null }], rounds: 1, tokens: { in: 1, out: 1 }, ms: 1, spotifySearches: 0 };
  const card = { tracks: [] };
  const fixed = { id: "a", card, evidence: { ...evidence, attempts: [{ attempt: 1, gap: "no title" }, { attempt: 2, gap: null }] } };
  const quota = { id: "b", error: "Spotify quota", evidence: { ...evidence, attempts: [] } };
  const lost = { id: "c", error: "terminated", evidence: { ...evidence, attempts: [] } };
  const gate = (cards: SavedEntry[]) => {
    const { options } = setup(t, (f) => {
      f.new = { cards, "reliability.json": { eval: "reliability", rubricHash: "c1", results: cards.map((c) => ({ id: c.id, ...reliability.grade(c)! })) } };
    });
    return report({ ...options, thresholds: { report: { "reliability.code.neverDelivered": { max: 0 } } } });
  };
  const held = gate([fixed, quota]);
  assert.equal(held.ok, true);
  assert.match(held.text, /✓ reliability\.code\.neverDelivered +0 /);
  const broken = gate([fixed, quota, lost]);
  assert.equal(broken.ok, false);
  assert.match(broken.text, /✗ reliability\.code\.neverDelivered +1 /);
});

test("only a `report` key sets gates", (t) => {
  const { options } = setup(t);
  assert.match(report({ ...options, thresholds: { aggregate: { "limits.code.passRate": { min: 1 } } } }).text, /No gates set/);
  const broken = report({ ...options, thresholds: { report: { "limits.code.passRate": { min: 0.9 } } } });
  assert.equal(broken.ok, false);
  assert.match(broken.text, /below min 0.9/);
  assert.equal(report({ ...options, thresholds: { report: { "limits.code.passRate": { min: 0.3 } } } }).ok, true);
});

test("every gate in thresholds.json finds its number in a graded run", (t) => {
  const evals = path.join(import.meta.dirname, "..");
  const load = (name: string) => readJson(path.join(evals, "fixtures", `${name}.json`));
  const { root, options } = setup(t);
  const run = path.join(root, "runs", "all");
  fs.mkdirSync(run);
  const { before, goodRefine } = load("edits");
  const cards = [load("tracks").good, load("constraints").good, { ...goodRefine, before, card: before }, load("privacy").good, load("reliability").firstTry];
  writeJson(path.join(run, "cards.json"), cards);
  gradeRuns([run], options.grades);
  const thresholds = readJson(path.join(evals, "thresholds.json"));
  const { text } = report({ ...options, run, thresholds });
  const gates = Object.entries<Rule>(thresholds.report).filter(([name]) => !name.startsWith("$"));
  assert.ok(gates.length);
  for (const [name, rule] of gates) {
    assert.ok(typeof rule.min === "number" || typeof rule.max === "number", `${name} has no min or max`);
    // a misspelled name reads as "no data", and a gate without data blocks nothing
    assert.ok(text.split("\n").some((l) => /^  [✓✗] /.test(l) && l.includes(` ${name} `)), `${name} finds no number`);
  }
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
  const results = [{ id: "gone", status: "fail", findings: [{ kind: "never-delivered" }] }];
  const reliability = { eval: "reliability", rubricHash: "c1", results, noCard: [], notApplicable: [] };
  const { options } = setup(t, (f) => { f.new = { cards: [{ id: "gone", error: "x" }], "reliability.json": reliability }; });
  const { ok, text } = report(options);
  assert.equal(ok, false);
  assert.match(text, /no card in this run/);
  assert.doesNotMatch(text, /OUT OF DATE|INCOMPLETE|FAIL/, "and for no other reason");
});
