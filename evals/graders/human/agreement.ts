// Can a judge be believed? Compares its verdicts with a person's labels.
//
// Usage:
//   node evals/graders/human/agreement.ts <eval> --labels <file> --judged <file> [--judged <file> ...]
//     --partial      save even if some labelled items were never judged
//     --key <file>   which note each label is for (default: note-sheet-key.json)
//     --out <dir>    default: agreement/ beside this file
//
// Free. Two numbers count: bad items missed and good items wrongly flagged.
// Plain agreement looks high whenever most items are good.
//
// Half of the labels are for tuning the rubric, half for measuring it. Only
// the tuning half's disagreements are shown: a rubric fixed on the other half
// has nothing honest left to be measured on.
//
// How many misses are too many is the owner's decision, so nothing here says
// pass. Until that decision the judge is advisory.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { readJson, writeJson } from "../../util.ts";
import { trialOf } from "../judge/ask.ts";
import type { ItemStatus, JudgedItem } from "../judge/ask.ts";
import type { JudgeFile } from "../judge/run.ts";

const AGREEMENT_DIR = path.join(import.meta.dirname, "agreement");
const DEFAULT_KEY = path.join(import.meta.dirname, "note-sheet-key.json");

// pass / fail / unknown are for labels on tracks (request-fit).
const GOOD = ["true", "no-fact", "pass"];
const BAD = ["wrong", "fail"];
const CANT_TELL = ["cant-tell", "unknown"];

type Where = { run: string; id: string; trial?: number; index: number };
type Half = "tune" | "measure";
type Counts = {
  labels: number; // labels on items this judge judged
  noRows: number; // of those, on cards that saved no search rows
  bad: number;
  badMissed: number; // the judge said fine
  badUnknown: number; // the judge couldn't say: not caught, not missed
  good: number;
  goodFlagged: number; // the judge said wrong
  goodUnknown: number;
  cantTell: number; // the person couldn't say, so it counts for neither
};
type Disagreement = Where & { item: string; label: string; judge: ItemStatus; comment?: string };
type Agreement = {
  eval: string;
  judge: JudgeFile["judge"];
  runs: string[];
  // True when the judge saw only the labelled notes, not whole cards. The
  // rubric is the same, but a score of a whole run was made another way.
  oneAtATime?: true;
  tune: Counts;
  measure: Counts;
  notJudged: string[]; // labelled, but the judge never saw it
  unlabelled: string[];
  disagreements: Disagreement[]; // the tuning half only
};

// An item keeps its half whatever else is on the sheet, and for good.
function halfOf(where: Where): Half {
  const name = [where.run, where.id, trialOf(where), where.index].join("/");
  return createHash("sha256").update(name).digest()[0]! % 2 ? "measure" : "tune";
}

// [{item, label}], or the file the labeling page downloads: {labels: [{id, label}]}.
function readLabels(raw: any): { item: string; label: string | null; comment?: string }[] {
  const rows = Array.isArray(raw) ? raw : raw?.labels;
  if (!Array.isArray(rows)) throw new Error("No labels in the labels file");
  const labels = rows.map((r) => ({ item: String(r.item ?? r.id), label: r.label ?? null, ...(r.comment ? { comment: String(r.comment) } : {}) }));
  const seen = new Set<string>();
  for (const { item, label } of labels) {
    if (seen.has(item)) throw new Error(`${item} is labelled twice`);
    seen.add(item);
    if (label !== null && ![...GOOD, ...BAD, ...CANT_TELL].includes(label)) throw new Error(`${item}: no label is called "${label}"`);
  }
  return labels;
}

// {n01: {run, id, index}}, or the note sheet's {items: [{id: "n01", run, entry, index}]}.
function readKey(raw: any): Map<string, Where> {
  if (Array.isArray(raw?.items)) {
    return new Map(raw.items.map((r: any) => [String(r.id), { run: r.run, id: r.entry, trial: r.trial, index: r.index }]));
  }
  return new Map(Object.entries(raw as Record<string, Where>));
}

const noCounts = (): Counts => ({ labels: 0, noRows: 0, bad: 0, badMissed: 0, badUnknown: 0, good: 0, goodFlagged: 0, goodUnknown: 0, cantTell: 0 });

// Item names repeat from sheet to sheet (n01, n02...), so a label read with
// another sheet's key lands on a note the person never saw. Lists without any
// sheet name, like a short hand-made one, are taken at their word.
function refuseMixedSheets(labels: any, key: any, judged: JudgeFile[]) {
  if (labels?.sheet !== key?.sheet) throw new Error(`The labels are for another sheet than the key (${labels?.sheet ?? "no name"}, ${key?.sheet ?? "no name"})`);
  const other = judged.find((f) => f.sheet !== undefined && f.sheet !== key?.sheet);
  if (other) throw new Error(`${other.run} was judged for another sheet (${other.sheet}, not ${key?.sheet ?? "a named one"})`);
}

function compareWithLabels(labelsFile: unknown, keyFile: unknown, judged: JudgeFile[]): Agreement {
  const first = judged[0];
  if (!first) throw new Error("No judge file given");
  if (judged.some((f) => f.eval !== first.eval || f.judge.model !== first.judge.model || f.judge.rubricHash !== first.judge.rubricHash)) {
    throw new Error("The judge files are not all from one judge with one rubric");
  }
  refuseMixedSheets(labelsFile, keyFile, judged);
  // Two judgings of one run would leave it open which verdict is meant.
  if (new Set(judged.map((f) => f.run)).size !== judged.length) throw new Error("Two judge files are for the same run");

  const name = (w: Where) => [w.run, w.id, trialOf(w), w.index].join("/");
  const verdicts = new Map<string, JudgedItem>();
  for (const file of judged) {
    for (const card of file.results) {
      if ("items" in card) for (const item of card.items) verdicts.set(name({ run: file.run, ...card, index: item.index }), item);
    }
  }

  const key = readKey(keyFile);
  const result: Agreement = {
    eval: first.eval, judge: first.judge, runs: judged.map((f) => f.run),
    ...(judged.some((f) => f.sheet !== undefined) ? { oneAtATime: true as const } : {}),
    tune: noCounts(), measure: noCounts(), notJudged: [], unlabelled: [], disagreements: [],
  };
  for (const { item, label, comment } of readLabels(labelsFile)) {
    const where = key.get(item);
    if (!where) throw new Error(`The key has no item ${item}`);
    if (label === null) {
      result.unlabelled.push(item);
      continue;
    }
    const verdict = verdicts.get(name(where));
    if (!verdict) {
      result.notJudged.push(item);
      continue;
    }
    const half = halfOf(where);
    const counts = result[half];
    counts.labels++;
    if (verdict.noRows) counts.noRows++;
    if (CANT_TELL.includes(label)) {
      counts.cantTell++;
      continue;
    }
    const bad = BAD.includes(label);
    const { status } = verdict;
    counts[bad ? "bad" : "good"]++;
    if (status === "unknown") counts[bad ? "badUnknown" : "goodUnknown"]++;
    const isWrong = status !== "unknown" && bad !== (status === "fail");
    if (isWrong) counts[bad ? "badMissed" : "goodFlagged"]++;
    if (half === "tune" && (isWrong || status === "unknown")) {
      const { run, id, index } = where;
      result.disagreements.push({ item, run, id, trial: trialOf(where), index, label, judge: status, ...(comment ? { comment } : {}) });
    }
  }
  return result;
}

const describe = (c: Counts) =>
  `${c.badMissed} of ${c.bad} bad items missed (${c.badUnknown} more "unknown"), ` +
  `${c.goodFlagged} of ${c.good} good items wrongly flagged (${c.goodUnknown} more "unknown")` +
  (c.cantTell ? `, ${c.cantTell} the person couldn't tell` : "");

function renderAgreement(a: Agreement): string {
  const lines = [
    `${a.eval}, judge ${a.judge.model}, rubric ${a.judge.rubricHash}`,
    `  to tune on: ${describe(a.tune)}`,
    `  measured:   ${describe(a.measure)}`,
  ];
  // The judge takes a saved row's word for a fact without asking the web.
  const { noRows, labels } = a.measure;
  if (noRows) lines.push(`  ${noRows} of ${labels} measured items had no saved rows: trusting a Spotify row was not checked.`);
  if (a.unlabelled.length) lines.push(`  ${a.unlabelled.length} items have no label yet. Finish them before reading on: the disagreements below show what the judge said.`);
  if (a.notJudged.length) lines.push(`  ${a.notJudged.length} labelled items were never judged: ${a.notJudged.join(", ")}`);
  if (a.disagreements.length) {
    lines.push("  Disagreements to tune on:");
    for (const d of a.disagreements) {
      lines.push(`    ${d.item} ${d.run} ${d.id} #${d.index + 1}: person ${d.label}, judge ${d.judge}${d.comment ? ` — ${d.comment}` : ""}`);
    }
  }
  if (!a.measure.bad) lines.push("  The measured half has no bad item, so nothing is known about what this judge misses.");
  lines.push("  Advisory. No limit is set for these numbers: the owner decides whether this judge may block a change.");
  return lines.join("\n");
}

const agreementFile = (dir: string, name: string, judge: JudgeFile["judge"]) => path.join(dir, `${name}.${judge.model}.${judge.rubricHash}.json`);

// The label check of exactly this judge and rubric, if one was made.
function findAgreement(dir: string, name: string, judge: JudgeFile["judge"]): Agreement | null {
  const file = agreementFile(dir, name, judge);
  return fs.existsSync(file) ? readJson(file) : null;
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      labels: { type: "string" },
      key: { type: "string" },
      judged: { type: "string", multiple: true },
      out: { type: "string" },
      partial: { type: "boolean" },
    },
  });
  const [name, extra] = positionals;
  if (!name || extra || !values.labels || !values.judged?.length) {
    throw new Error("Usage: agreement.ts <eval> --labels <file> --judged <file> [--judged <file>] [--key <file>] [--out <dir>] [--partial]");
  }
  const judged: JudgeFile[] = values.judged.map((f) => readJson(f));
  if (judged.some((f) => f.eval !== name)) throw new Error(`Not every judge file is for ${name}`);
  const result = compareWithLabels(readJson(values.labels), readJson(values.key ?? DEFAULT_KEY), judged);
  console.log(renderAgreement(result));
  if (!result.tune.labels && !result.measure.labels) throw new Error("NOTHING COMPARED: the judge judged none of the labelled items");
  // Half-finished labels must not make report.ts call the judge checked.
  if (result.unlabelled.length) throw new Error("Not saved: the labels are unfinished");
  // A forgotten file must not replace a full check with a thin one.
  const missing = result.notJudged.length;
  if (missing && !values.partial) {
    throw new Error(`Not saved: ${missing} labelled ${missing === 1 ? "item was" : "items were"} never judged. Give every judge file, or --partial if the judge can't answer them`);
  }
  const out = values.out ?? AGREEMENT_DIR;
  fs.mkdirSync(out, { recursive: true });
  writeJson(agreementFile(out, name, result.judge), result);
  console.log(`-> ${agreementFile(out, name, result.judge)}`);
}

if (import.meta.main) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}

export { AGREEMENT_DIR, agreementFile, compareWithLabels, findAgreement, halfOf, readKey, renderAgreement };
export type { Agreement };
