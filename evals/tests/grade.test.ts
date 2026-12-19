// grade.ts: reads a run, writes beside it, and never reports an empty run as
// a good one.

import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GRADES_DIR, gradeRuns } from "../grade.ts";
import { readJson, writeJson } from "../util.ts";

const fixture = (name: string) => readJson(path.join(import.meta.dirname, "..", "fixtures", `${name}.json`));
const { good, bad } = fixture("limits");
const jam = fixture("jam-notes");

// One throwaway evals folder: runs/<name>/cards.json for each entry given.
function setup(t: TestContext, runs: Record<string, unknown[] | null>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grade-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const dirs = Object.entries(runs).map(([name, entries]) => {
    const dir = path.join(root, "runs", name);
    fs.mkdirSync(dir, { recursive: true });
    if (entries) writeJson(path.join(dir, "cards.json"), entries);
    return dir;
  });
  return { dirs, out: path.join(root, "grades"), root };
}

test("a run's grades land in <out>/<run>/ and the run is untouched", (t) => {
  const { dirs, out } = setup(t, { r1: [good, bad, { id: "lost", error: "terminated" }] });
  const before = fs.readFileSync(path.join(dirs[0]!, "cards.json"), "utf8");
  const { ok } = gradeRuns(dirs, out);
  assert.strictEqual(ok, true, "over-limit cards are a result, not a failed run");

  const grade = readJson(path.join(out, "r1", "limits.json"));
  assert.deepStrictEqual(
    { eval: grade.eval, run: grade.run, cards: grade.cards, notes: grade.notes, noCard: grade.noCard },
    { eval: "limits", run: "r1", cards: 2, notes: 16, noCard: ["lost"] }
  );
  assert.deepStrictEqual(grade.statuses, { pass: 1, fail: 1 });
  assert.deepStrictEqual(grade.findings, { title: 1, vibe: 1, note: 1, repeat: 1 });
  assert.deepStrictEqual(grade.results.map((r: any) => [r.id, r.status]), [[good.id, "pass"], [bad.id, "fail"]]);

  assert.deepStrictEqual(fs.readdirSync(dirs[0]!), ["cards.json"]);
  assert.strictEqual(fs.readFileSync(path.join(dirs[0]!, "cards.json"), "utf8"), before);
});

test("an eval that applies to no card reports no data and writes nothing", (t) => {
  const { dirs, out } = setup(t, { mix: [good] });
  const { text } = gradeRuns(dirs, out);
  assert.deepStrictEqual(fs.readdirSync(path.join(out, "mix")), ["limits.json"]);
  assert.match(text, /jam-notes.*no data/);
});

test("jam cards get both evals, and flags ask for a person", (t) => {
  const { dirs, out } = setup(t, { jam: [jam.good, jam.innocent] });
  const { text } = gradeRuns(dirs, out);
  const grade = readJson(path.join(out, "jam", "jam-notes.json"));
  assert.deepStrictEqual(grade.statuses, { clear: 1, flagged: 1 });
  assert.match(text, /person/);
});

test("a run that measured nothing is not ok", (t) => {
  const allFailed = setup(t, { dead: [{ id: "lost", error: "terminated" }], fine: [good] });
  assert.strictEqual(gradeRuns(allFailed.dirs, allFailed.out).ok, false);
  const noCards = setup(t, { reliability: null });
  assert.strictEqual(gradeRuns(noCards.dirs, noCards.out).ok, false);
});

test("a folder with no cards.json is named and skipped beside a real run", (t) => {
  const { dirs, out } = setup(t, { reliability: null, real: [good] });
  const { ok, text } = gradeRuns(dirs, out);
  assert.strictEqual(ok, true);
  assert.match(text, /reliability.*no saved cards/);
});

test("totals add up across runs", (t) => {
  const { dirs, out } = setup(t, { a: [good, bad], b: [bad] });
  assert.match(gradeRuns(dirs, out).text, /all runs.*limits: 3 cards, 24 notes.*1 pass.*2 fail.*2 title, 2 vibe, 2 note/s);
});

test("grades never go into a runs folder", (t) => {
  const { dirs, root } = setup(t, { r1: [good] });
  for (const out of [dirs[0]!, path.join(root, "runs"), path.join(root, "runs", "new")]) {
    assert.throws(() => gradeRuns(dirs, out), /runs/);
  }
  assert.throws(() => gradeRuns(dirs, path.join(import.meta.dirname, "..", "runs")), /runs/);
  assert.deepStrictEqual(fs.readdirSync(path.join(root, "runs")), ["r1"]);
  assert.strictEqual(GRADES_DIR, path.join(import.meta.dirname, "..", "grades"));
});

test("a missing folder, or the same run twice, is refused", (t) => {
  const { dirs, out, root } = setup(t, { r1: [good] });
  assert.throws(() => gradeRuns([path.join(root, "runs", "typo")], out), /not found/);
  assert.throws(() => gradeRuns([dirs[0]!, dirs[0]!], out), /twice/);
});
