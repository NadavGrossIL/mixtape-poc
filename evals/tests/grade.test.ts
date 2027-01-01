// grade.ts: reads a run, writes beside it, and never reports an empty run as
// a good one.

import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { allRuns, gradeRuns, rubricHash } from "../grade.ts";
import { GRADES_DIR, gitIn, gradesDir, readJson, writeJson } from "../util.ts";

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
  assert.ok(!fs.existsSync(path.join(out, "mix", "jam-notes.json")));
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
  // a link to one is one
  const link = path.join(root, "link");
  fs.symlinkSync(path.join(root, "runs"), link);
  assert.throws(() => gradeRuns(dirs, path.join(link, "new")), /runs/);
  assert.deepStrictEqual(fs.readdirSync(path.join(root, "runs")), ["r1"]);
  assert.strictEqual(GRADES_DIR, path.join(import.meta.dirname, "..", "grades"));
});

test("the graders' hash changes with their code, and not with a file that Finder leaves", (t) => {
  const { root } = setup(t, {});
  fs.writeFileSync(path.join(root, "limits.ts"), "one");
  const before = rubricHash(root);
  fs.writeFileSync(path.join(root, ".DS_Store"), "icons");
  assert.strictEqual(rubricHash(root), before);
  fs.writeFileSync(path.join(root, "limits.ts"), "two");
  assert.notStrictEqual(rubricHash(root), before);
});

test("a missing folder, or the same run twice, is refused", (t) => {
  const { dirs, out, root } = setup(t, { r1: [good] });
  assert.throws(() => gradeRuns([path.join(root, "runs", "typo")], out), /not found/);
  assert.throws(() => gradeRuns([dirs[0]!, dirs[0]!], out), /twice/);
});

// What generate.ts saves for a run that died before a card arrived.
const lost = (id: string, trial = 1) => ({
  id, trial, error: "terminated", errorClass: "TypeError",
  evidence: { searches: [], attempts: [], rounds: 1, tokens: { in: 10, out: 2 }, ms: 900, spotifySearches: 0 },
});

test("reliability is handed the runs that never delivered; the others are not", (t) => {
  const { dirs, out } = setup(t, { r1: [good, lost("gone")] });
  gradeRuns(dirs, out);
  const grade = readJson(path.join(out, "r1", "reliability.json"));
  assert.deepStrictEqual(grade.results.map((r: any) => [r.id, r.trial, r.status]), [["gone", 1, "fail"]]);
  assert.strictEqual(grade.notes, 0);
  assert.deepStrictEqual(grade.notApplicable, [good.id], "a card saved without evidence is not a pass");
  assert.strictEqual(grade.summary.all.neverDelivered.text, "1 of 1");
  assert.deepStrictEqual(readJson(path.join(out, "r1", "limits.json")).noCard, ["gone"]);
});

test("a run where every card was lost still shows why, and is not ok", (t) => {
  const { dirs, out } = setup(t, { dead: [lost("a"), lost("b")] });
  assert.strictEqual(gradeRuns(dirs, out).ok, false);
  assert.strictEqual(readJson(path.join(out, "dead", "reliability.json")).cards, 2);
});

test("trials of one case are told apart", (t) => {
  const { dirs, out } = setup(t, { r1: [{ ...good, trial: 1 }, { ...bad, id: good.id, trial: 2 }] });
  gradeRuns(dirs, out);
  const { results } = readJson(path.join(out, "r1", "limits.json"));
  assert.deepStrictEqual(results.map((r: any) => [r.id, r.trial, r.status]), [[good.id, 1, "pass"], [good.id, 2, "fail"]]);
});

test("files fetched beforehand reach the grader that asks for them", (t) => {
  const track = { artist: "Blur", title: "Parklife", note: "Loud.", shownReleaseDate: "1994-04-25" };
  const entry = { id: "britpop", era: { from: 1990, to: 1999 }, card: { title: "T", vibe: "V", tracks: [track] } };
  const { dirs, out } = setup(t, { r1: [entry] });
  gradeRuns(dirs, out);
  const file = path.join(out, "r1", "year-fit.json");
  assert.deepStrictEqual(readJson(file).statuses, { unknown: 1 }, "not looked up is not a pass");
  fs.mkdirSync(path.join(out, "r1", "inputs"));
  writeJson(path.join(out, "r1", "inputs", "year-fit-lookups.json"), { "britpop#1#1": { artist: "Blur", title: "Parklife", year: 1994 } });
  gradeRuns(dirs, out);
  assert.deepStrictEqual(readJson(file).statuses, { pass: 1 });
});

test("a card saved with an error is not a result", (t) => {
  const halfway = { ...lost("gone"), card: good.card };
  const { dirs, out } = setup(t, { r1: [good, halfway] });
  gradeRuns(dirs, out);
  assert.deepStrictEqual(readJson(path.join(out, "r1", "limits.json")).noCard, ["gone"]);
  assert.deepStrictEqual(readJson(path.join(out, "r1", "reliability.json")).statuses, { fail: 1 });
});

test("a failed run that was retried still counts against reliability", (t) => {
  const evidence = { ...lost("x").evidence, attempts: [{ attempt: 1, gap: null }] };
  const { error, errorClass, evidence: before } = lost("x");
  const { dirs, out } = setup(t, { r1: [{ ...good, evidence, retried: [{ error, errorClass, evidence: before }] }] });
  gradeRuns(dirs, out);
  const grade = readJson(path.join(out, "r1", "reliability.json"));
  assert.deepStrictEqual(grade.statuses, { fail: 1, pass: 1 });
  assert.strictEqual(grade.summary.all.passed.text, "1 of 2");
  assert.deepStrictEqual(readJson(path.join(out, "r1", "limits.json")).statuses, { pass: 1 });
});

test("a grade that no longer applies does not stay behind", (t) => {
  const { dirs, out } = setup(t, { r1: [good] });
  gradeRuns(dirs, out);
  const file = path.join(out, "r1", "limits.json");
  assert.ok(fs.existsSync(file));
  writeJson(path.join(dirs[0]!, "cards.json"), [lost("gone")]);
  gradeRuns(dirs, out);
  assert.ok(!fs.existsSync(file));
});

test("a code grade names the grader's version, so old and new can be compared", (t) => {
  const { dirs, out } = setup(t, { r1: [good] });
  gradeRuns(dirs, out);
  assert.match(readJson(path.join(out, "r1", "limits.json")).rubricHash, /^[0-9a-f]{12}$/);
});

test("a card with a song that has no name is unknown, and the rest is still graded", (t) => {
  const broken = structuredClone(good);
  broken.id = "broken";
  delete broken.card.tracks[3].artist;
  const { dirs, out } = setup(t, { r1: [broken, good] });
  gradeRuns(dirs, out);
  const grade = readJson(path.join(out, "r1", "limits.json"));
  assert.deepStrictEqual(grade.results.map((r: any) => [r.id, r.status]), [["broken", "unknown"], [good.id, "pass"]]);
  assert.deepStrictEqual(grade.findings, { malformed: 1 });
});

// The repo is public and grades quote the cards: a private run must not be
// graded into evals/grades/ just because its folder is there.
function setupRepo(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grade-repo-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const runs = path.join(root, "evals", "runs");
  for (const name of ["private", "public"]) {
    fs.mkdirSync(path.join(runs, name), { recursive: true });
    writeJson(path.join(runs, name, "cards.json"), [good]);
  }
  // in git, but with no cards to grade: not a private run
  fs.mkdirSync(path.join(runs, "summary-only"));
  // the notes of a private run may be in git when its cards are not
  writeJson(path.join(runs, "private", "run.json"), {});
  const git = (...args: string[]) => gitIn(root, ...args);
  return { root, git, run: (name: string) => path.join(runs, name) };
}

test("with nothing named, a run whose cards are not in git is left out", (t) => {
  const { root, git, run } = setupRepo(t);
  git("init");
  git("add", "evals/runs/public/cards.json", "evals/runs/private/run.json");
  assert.deepStrictEqual(allRuns(undefined, root), { dirs: [run("public"), run("summary-only")], leftOut: 1 });
});

// A git hook sets GIT_DIR for everything it starts, and git then works on that
// repo whatever folder it is run in.
test("a repo named by the environment is neither asked nor changed", (t) => {
  const { root, git, run } = setupRepo(t);
  const other = setupRepo(t);
  other.git("init");
  other.git("add", "evals/runs/private/cards.json");
  const config = path.join(other.root, ".git", "config");
  const before = fs.readFileSync(config, "utf8");
  process.env.GIT_DIR = path.join(other.root, ".git");
  t.after(() => delete process.env.GIT_DIR);

  git("init");
  git("add", "evals/runs/public/cards.json");
  assert.ok(!allRuns(undefined, root).dirs.includes(run("private")));
  assert.strictEqual(fs.readFileSync(config, "utf8"), before);
});

test("with --out, git is not asked", (t) => {
  const { root, run } = setupRepo(t); // not a git repo, so asking would throw
  assert.deepStrictEqual(allRuns("/elsewhere", root), { dirs: [run("private"), run("public"), run("summary-only")], leftOut: 0 });
  assert.strictEqual(gradesDir([run("private")], "/elsewhere", root), "/elsewhere");
});

test("a run that is not in git is graded only with --out, even when it is named", (t) => {
  const { root, git, run } = setupRepo(t);
  git("init");
  git("add", "evals/runs/public/cards.json");
  assert.strictEqual(gradesDir([run("public")], undefined, root), GRADES_DIR);
  assert.throws(() => gradesDir([run("public"), run("private")], undefined, root), /private.*--out/);
  // nothing in it to give away: gradeRuns says that it has no cards
  assert.strictEqual(gradesDir([run("no-such-run")], undefined, root), GRADES_DIR);
  // and the same through a link to the repo
  const link = `${root}-link`;
  fs.symlinkSync(root, link);
  t.after(() => fs.rmSync(link));
  const linked = (name: string) => path.join(link, path.relative(root, run(name)));
  assert.strictEqual(gradesDir([linked("public")], undefined, root), GRADES_DIR);
  assert.throws(() => gradesDir([linked("private")], undefined, root), /private.*--out/);
});

test("when git can't say what is public, nothing is graded", (t) => {
  const { root, run } = setupRepo(t);
  assert.throws(() => allRuns(undefined, root), /git/);
  assert.throws(() => gradesDir([run("public")], undefined, root), /git/);
});

test("every tool that writes grades asks whether the run is in git", (t) => {
  // no cards in it: a tool that forgets to ask does nothing either
  const { dirs } = setup(t, { secret: [] });
  for (const [tool, ...args] of [["grade.ts"], ["graders/code/year-fit-lookup.ts"], ["graders/judge/run.ts", "note-truth", "--dry-run"], ["graders/human/replace-fit.ts", "sheet"]]) {
    const { status, stderr } = spawnSync(process.execPath, [path.join(import.meta.dirname, "..", tool!), ...args, dirs[0]!], { encoding: "utf8", env: { PATH: process.env.PATH } });
    assert.match(stderr, /^Not in git: .*secret\. .*--out/, tool);
    assert.strictEqual(status, 1, tool);
  }
});
