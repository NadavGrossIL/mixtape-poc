// The label check: misses and false flags counted right, and nothing that
// sounds like an approval.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { readJson, writeJson } from "../util.ts";
import { agreementFile, compareWithLabels, findAgreement, halfOf, renderAgreement } from "../graders/human/agreement.ts";
import type { Agreement } from "../graders/human/agreement.ts";

const fixture = () => readJson(path.join(import.meta.dirname, "..", "fixtures", "agreement.json"));
const compare = (f = fixture()) => compareWithLabels(f.labels, f.key, [f.judged]);
const both = (a: Agreement) => Object.fromEntries(Object.keys(a.tune).map((k) => [k, a.tune[k as "bad"] + a.measure[k as "bad"]]));

test("misses, false flags, unknowns and can't-tells are counted apart", () => {
  const got = compare();
  assert.deepEqual(both(got), { labels: 8, noRows: 2, bad: 3, badMissed: 1, badUnknown: 1, good: 4, goodFlagged: 1, goodUnknown: 1, cantTell: 1 });
  assert.deepEqual(got.notJudged, ["n09"]);
});

test("an item keeps its half, and the halves are about even", () => {
  const places = Array.from({ length: 200 }, (_, i) => ({ run: "r", id: `c${Math.floor(i / 8)}`, index: i % 8 }));
  const halves = places.map(halfOf);
  const tune = halves.filter((h) => h === "tune").length;
  assert.ok(tune > 80 && tune < 120, String(tune));
  assert.deepEqual([...places].reverse().map(halfOf).reverse(), halves);
  assert.equal(halfOf({ ...places[0]!, trial: 1 }), halves[0], "no trial means the first");
});

test("only the tuning half's disagreements are shown", () => {
  const got = compare();
  assert.ok(got.disagreements.every((d) => halfOf(d) === "tune"));
  assert.equal(got.disagreements.length, got.tune.badMissed + got.tune.badUnknown + got.tune.goodFlagged + got.tune.goodUnknown);
});

test("the brief format works too, and pass/fail labels", () => {
  const f = fixture();
  const key = Object.fromEntries(f.key.items.map((i: any) => [i.id, { run: i.run, id: i.entry, index: i.index }]));
  const labels = f.labels.labels.map((l: any) => ({ item: l.id, label: l.label }));
  assert.deepEqual(both(compareWithLabels(labels, key, [f.judged])), both(compare()));
  const tracks = compareWithLabels([{ item: "n01", label: "fail" }, { item: "n04", label: "pass" }, { item: "n02", label: "unknown" }], key, [f.judged]);
  assert.deepEqual(both(tracks), { labels: 3, noRows: 2, bad: 1, badMissed: 0, badUnknown: 0, good: 1, goodFlagged: 1, goodUnknown: 0, cantTell: 1 });
});

test("labels, key and judged notes must be from one sheet", () => {
  const f = fixture();
  const other = { ...f.key, sheet: "y" };
  assert.throws(() => compareWithLabels(f.labels, other, [f.judged]), /another sheet/);
  const { sheet: _, ...unnamed } = f.key;
  assert.throws(() => compareWithLabels(f.labels, unnamed, [f.judged]), /another sheet/, "unnamed is not proof");
  assert.throws(() => compareWithLabels(f.labels, f.key, [{ ...f.judged, sheet: "y" }]), /another sheet/);
  assert.equal(both(compareWithLabels(f.labels, f.key, [{ ...f.judged, sheet: "x" }])).labels, 8);
});

test("notes judged without saved rows leave one rule of the judge unchecked, and it says so", () => {
  const measured = (noRows: boolean) => {
    const f = fixture();
    for (const item of f.judged.results[0].items) item.noRows = noRows;
    return renderAgreement(compare(f));
  };
  assert.match(measured(true), /(\d) of \1 measured items had no saved rows: trusting a Spotify row was not checked/);
  assert.doesNotMatch(measured(false), /saved rows/);
});

test("bad input is refused", () => {
  const f = fixture();
  const one = (label: unknown, id = "n01") => ({ sheet: "x", labels: [{ id, label }] });
  assert.throws(() => compareWithLabels(one("maybe"), f.key, [f.judged]), /maybe/);
  assert.throws(() => compareWithLabels(one("true", "n99"), f.key, [f.judged]), /n99/);
  assert.throws(() => compareWithLabels({ sheet: "x", labels: [...one("true").labels, ...one("wrong").labels] }, f.key, [f.judged]), /twice/);
  const other = { ...f.judged, run: "run-2", judge: { model: "judge-model", rubricHash: "def" } };
  assert.throws(() => compareWithLabels(f.labels, f.key, [f.judged, other]), /one rubric/);
  assert.throws(() => compareWithLabels(f.labels, f.key, [f.judged, f.judged]), /same run/);
});

test("it never says the judge is good enough", () => {
  const text = renderAgreement(compare());
  assert.match(text, /Advisory.*owner decides/);
  assert.doesNotMatch(text, /trusted|passed|good enough|%/i);
  const f = fixture();
  const onlyGood = compareWithLabels({ sheet: "x", labels: f.labels.labels.filter((l: any) => l.label === "true") }, f.key, [f.judged]);
  assert.match(renderAgreement(onlyGood), /no bad item/);
});

test("the command saves one file per judge and rubric, but not for unfinished labels", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agreement-"));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const f = fixture();
  for (const name of ["key", "labels", "judged"]) writeJson(path.join(dir, `${name}.json`), f[name]);
  const run = (...more: string[]) => spawnSync(process.execPath, [
    path.join(import.meta.dirname, "..", "graders", "human", "agreement.ts"), "note-truth",
    ...["labels", "key", "judged"].flatMap((n) => [`--${n}`, path.join(dir, `${n}.json`)]), "--out", dir, ...more,
  ], { encoding: "utf8" });
  const gaps = run();
  assert.equal(gaps.status, 1, "one missing run must not replace a full check");
  assert.match(gaps.stderr, /1 labelled item was never judged/);
  assert.equal(findAgreement(dir, "note-truth", f.judged.judge), null);

  const ok = run("--partial");
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(findAgreement(dir, "note-truth", f.judged.judge)?.notJudged.length, 1);
  assert.equal(findAgreement(dir, "note-truth", { ...f.judged.judge, rubricHash: "def" }), null, "another rubric was never checked");

  fs.rmSync(agreementFile(dir, "note-truth", f.judged.judge));
  f.labels.labels[0].label = null;
  writeJson(path.join(dir, "labels.json"), f.labels);
  const unfinished = run("--partial");
  assert.equal(unfinished.status, 1);
  assert.match(unfinished.stderr, /unfinished/);
  assert.equal(findAgreement(dir, "note-truth", f.judged.judge), null);
});
