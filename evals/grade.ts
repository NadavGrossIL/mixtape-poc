// Grade cards that were already saved. Free: no model, no Spotify, no keys.
//
// Usage:
//   node evals/grade.ts                          # every run whose cards are in git
//   node evals/grade.ts evals/runs/<run> ...     # only these
//   node evals/grade.ts <run dirs> --out <dir>   # write somewhere else
//   node evals/grade.ts --out <dir>              # every run in evals/runs/, private ones too
//
// Writes <out>/<run>/<eval>.json, one file per eval that applies; <out> is
// evals/grades/ beside this file, wherever the run was read from. Never writes
// to a runs folder: those are evidence. Code grades are reproducible, so
// rerunning replaces them (and they carry no timestamp, so git shows a diff
// only when a grade moved). Judge grades will not be: add, don't overwrite.
//
// The repo is public. Grades quote the cards, so a run that is not in git
// needs --out pointing outside the repo. Without --out such a run is refused when
// it is named, and otherwise left out and counted in the last line.
//
// Exit 1 when a run measured nothing. A card over a limit is a result here, not
// a failure: report.ts applies the gates.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { REPO_ROOT, gradesDir, notInGit, readJson, refuseRunsFolder, writeJson } from "./util.ts";
import { limits } from "./graders/code/limits.ts";
import { readable } from "./graders/code/readable.ts";
import { jamNotes } from "./graders/code/jam-notes.ts";
import { tracks } from "./graders/code/tracks.ts";
import { constraints } from "./graders/code/constraints.ts";
import { edits } from "./graders/code/edits.ts";
import { privacy } from "./graders/code/privacy.ts";
import { arrived, everyRun, reliability, summarizeReliability } from "./graders/code/reliability.ts";
import { summarizeYearFit, yearFit } from "./graders/code/year-fit.ts";
import { noteTruthCode } from "./graders/code/note-truth.ts";
import type { Finding, Grade, Grader, SavedEntry } from "./graders/types.ts";

const GRADERS = [
  limits, readable, tracks, constraints, edits, privacy, jamNotes, yearFit, noteTruthCode, reliability,
] as Grader<SavedEntry>[];
// The evals whose result is more than a count per status.
const SUMMARIES: Record<string, (entries: SavedEntry[], inputs: Record<string, unknown>) => unknown> = {
  [reliability.name]: (entries) => summarizeReliability(entries),
  [yearFit.name]: summarizeYearFit,
};

type Counts = Record<string, number>;
type RunGrade = {
  eval: string;
  rubricHash: string;
  run: string;
  cards: number; // graded by this eval; for reliability, runs with or without a card
  notes: number; // on those cards
  noCard: string[]; // entries that failed before a card arrived
  notApplicable: string[]; // cards this eval does not ask about
  statuses: Counts;
  findings: Counts;
  results: ({ id: string; trial?: number } & Grade)[];
  summary?: unknown; // SUMMARIES, above
};

function count(names: string[]): Counts {
  const counts: Counts = {};
  for (const name of names) counts[name] = (counts[name] ?? 0) + 1;
  return counts;
}

// What decided the grade: report.ts compares two runs only when it is the same,
// and asks for new grades when it is no longer this one.
// All of graders/code/, because the graders share code with each other.
const CODE = path.join(import.meta.dirname, "graders", "code");
function rubricHash(dir: string): string {
  const files = fs.readdirSync(dir).filter((file) => file.endsWith(".ts")).sort(); // Finder leaves a .DS_Store
  const hash = files.reduce((h, file) => h.update(file).update(fs.readFileSync(path.join(dir, file))), createHash("sha256"));
  return hash.digest("hex").slice(0, 12);
}
const RUBRIC_HASH = rubricHash(CODE);

// Answers fetched beforehand, so grading itself stays offline (year-fit-lookup.ts).
function readInputs(dir: string): Record<string, unknown> {
  if (!fs.existsSync(dir)) return {};
  const files = fs.readdirSync(dir).filter((file) => file.endsWith(".json"));
  return Object.fromEntries(files.map((file) => [path.basename(file, ".json"), readJson(path.join(dir, file))]));
}

// The server never saves a song without a name, but one such row must not take
// the whole run's grades down. Any other crash is a bug in the grader: let it.
function gradeEntry(grader: Grader<SavedEntry>, entry: SavedEntry, inputs: Record<string, unknown>): Grade | null {
  try {
    return grader.grade(entry, inputs);
  } catch (err) {
    const row = entry.card?.tracks.findIndex((t) => typeof t?.artist !== "string" || typeof t?.title !== "string") ?? -1;
    if (row === -1) throw err;
    return { status: "unknown", findings: [{ kind: "malformed", track: row + 1, detail: "this song has no artist or title", text: "" }] };
  }
}

function gradeRun(run: string, entries: SavedEntry[], grader: Grader<SavedEntry>, inputs: Record<string, unknown>): RunGrade {
  const results: RunGrade["results"] = [];
  const noCard: string[] = [];
  const notApplicable: string[] = [];
  let notes = 0;
  for (const entry of grader.gradesFailures ? everyRun(entries) : entries) {
    if (!arrived(entry) && !grader.gradesFailures) {
      noCard.push(entry.id);
      continue;
    }
    const grade = gradeEntry(grader, entry, inputs);
    if (!grade) {
      notApplicable.push(entry.id);
      continue;
    }
    results.push({ id: entry.id, ...(entry.trial ? { trial: entry.trial } : {}), ...grade });
    notes += entry.card?.tracks.length ?? 0;
  }
  return {
    eval: grader.name,
    rubricHash: RUBRIC_HASH,
    run,
    cards: results.length,
    notes,
    noCard,
    notApplicable,
    statuses: count(results.map((r) => r.status)),
    findings: count(results.flatMap((r) => r.findings.map((f: Finding) => f.kind))),
    results,
    ...(results.length && SUMMARIES[grader.name] ? { summary: SUMMARIES[grader.name]!(entries, inputs) } : {}),
  };
}

const list = (counts: Counts) => Object.entries(counts).map(([name, n]) => `${n} ${name}`).join(", ");

function line(name: string, grades: RunGrade[]): string {
  const cards = grades.reduce((n, g) => n + g.cards, 0);
  if (!cards) return `  ${name}: no data`;
  const notes = grades.reduce((n, g) => n + g.notes, 0);
  const merge = (pick: (g: RunGrade) => Counts) =>
    count(grades.flatMap((g) => Object.entries(pick(g)).flatMap(([k, n]) => Array<string>(n).fill(k))));
  const statuses = merge((g) => g.statuses);
  const findings = list(merge((g) => g.findings));
  return (
    `  ${name}: ${cards} cards, ${notes} notes — ${list(statuses)}` +
    (findings ? ` (${findings})` : "") +
    (statuses.flagged ? " — a person decides each flag" : "")
  );
}

function gradeRuns(dirs: string[], outDir: string): { ok: boolean; text: string } {
  const runDirs = dirs.map((dir) => path.resolve(dir));
  const out = path.resolve(outDir);
  for (const dir of runDirs) if (!fs.existsSync(dir)) throw new Error(`Run dir not found: ${dir}`);
  // two folders of one name would overwrite each other's grades and count twice
  const names = runDirs.map((dir) => path.basename(dir));
  const twice = names.find((name, i) => names.indexOf(name) !== i);
  if (twice) throw new Error(`Run given twice: ${twice}`);
  refuseRunsFolder(out, runDirs);

  const lines: string[] = [];
  const all = new Map<string, RunGrade[]>(GRADERS.map((g) => [g.name, []]));
  let empty = 0;
  let graded = 0;
  for (const [i, dir] of runDirs.entries()) {
    const run = names[i]!;
    const cardsPath = path.join(dir, "cards.json");
    if (!fs.existsSync(cardsPath)) {
      lines.push(`${run}: no saved cards, skipped`);
      continue;
    }
    const entries: SavedEntry[] = readJson(cardsPath);
    const lost = entries.filter((e) => !arrived(e)).length;
    lines.push(`${run}: ${entries.length} entries${lost ? `, ${lost} never became a card` : ""}`);
    if (lost === entries.length) {
      empty++;
      lines.push("  NOTHING MEASURED: no card in this run");
    } else graded++;
    const inputs = readInputs(path.join(out, run, "inputs"));
    for (const grader of GRADERS) {
      const result = gradeRun(run, entries, grader, inputs);
      all.get(grader.name)!.push(result);
      lines.push(line(grader.name, [result]));
      const file = path.join(out, run, `${grader.name}.json`);
      if (!result.cards) {
        fs.rmSync(file, { force: true }); // an earlier grade of cards that are gone
        continue;
      }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      writeJson(file, result);
    }
  }
  lines.push(`all runs: ${graded} graded`, ...[...all].map(([name, grades]) => line(name, grades)));
  return { ok: graded > 0 && empty === 0, text: lines.join("\n") };
}

// Every run in evals/runs/. Without --out those that are not in git are left out.
function allRuns(out: string | undefined, root = REPO_ROOT): { dirs: string[]; leftOut: number } {
  const runs = path.join(root, "evals", "runs");
  const dirs = fs.readdirSync(runs).sort().map((run) => path.join(runs, run));
  const hidden = out === undefined ? notInGit(dirs, root) : [];
  return { dirs: dirs.filter((dir) => !hidden.includes(dir)), leftOut: hidden.length };
}

if (import.meta.main) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: "string" } } });
    const { dirs, leftOut } = positionals.length ? { dirs: positionals, leftOut: 0 } : allRuns(values.out);
    const { ok, text } = gradeRuns(dirs, gradesDir(dirs, values.out));
    console.log(text);
    if (leftOut) console.log(`left out: ${leftOut} run(s) not in git. To grade one, name it and pass --out with a folder outside the repo`);
    if (!ok) process.exitCode = 1;
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}

export { RUBRIC_HASH, rubricHash, allRuns, gradeRuns };
export type { RunGrade };
