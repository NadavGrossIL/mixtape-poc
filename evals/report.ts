// What the graders found in one run, one line per eval. Free: it only reads
// files that grade.ts, the judges and the readers wrote.
//
// Usage:
//   node evals/report.ts <run>                  # a folder in runs/, or a path
//   node evals/report.ts <run> --old <run>      # and what changed, case by case
//     --grades <dir>                            # instead of evals/grades/
//
// There is no overall score: it would hide what broke. "unknown" and "no data"
// are never counted as a pass, and traps are counted apart, because they are
// there to find faults and don't describe a typical visitor.
//
// Exit 1 when a gate is broken, or when the gates can't be believed: nothing
// was measured, a planned run was never made, or the run or the graders changed
// after it was graded. Gates are the `report` key of thresholds.json, by paths like
// "limits.code.passRate"; its other keys belong to the old scripts. A gate
// without data is skipped, and the last line of the gates says so.

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { GRADES_DIR, RUNS_DIR, readJson } from "./util.ts";
import { checkThresholds, renderChecks } from "./metrics.ts";
import type { Rule } from "./metrics.ts";
import { delivered, isTrap, trialOf } from "./graders/judge/ask.ts";
import { everyRun } from "./graders/code/reliability.ts";
import { latestFile } from "./graders/judge/run.ts";
import type { JudgeFile } from "./graders/judge/run.ts";
import { RUBRIC_HASH } from "./grade.ts";
import type { RunGrade } from "./grade.ts";
import { AGREEMENT_DIR, findAgreement } from "./graders/human/agreement.ts";
import type { Case, SavedEntry } from "./graders/types.ts";

const JUDGES = ["note-truth", "request-fit", "year-fit"];
// The order they are shown in. no-fact is counted apart: it is no verdict.
const STATUSES = ["pass", "fail", "clear", "flagged", "unknown"];

// One graded thing: a card for code and people, a note or track for a judge.
type Item = { id: string; trap: boolean; status: string; [detail: string]: unknown };
type Graded = {
  eval: string;
  by: "code" | "person" | "judge";
  unit: "cards" | "runs" | "notes" | "tracks" | "songs";
  grader: string | null; // what must match before two runs compare; null: not recorded
  items: Item[];
  notes: string[]; // what a reader must know next to the score
  outOfDate?: boolean; // the run or the graders changed after this was graded
};
type Run = {
  name: string;
  entries: SavedEntry[] | null;
  graded: Graded[];
  sheets: string[];
  incomplete: string | null; // what is missing of the runs that were planned
};

const share = (n: number, of: number) => (of ? `${n} of ${of}, ${Math.round((n / of) * 100)}%` : "no data");
const tally = (names: string[]) => names.reduce<Record<string, number>>((all, n) => ({ ...all, [n]: (all[n] ?? 0) + 1 }), {});
const listed = (counts: Record<string, number>) => Object.entries(counts).map(([name, n]) => `${n} ${name}`).join(", ");

// --- reading ------------------------------------------------------------------------

function judgeNotes(file: JudgeFile, agreementDir: string): string[] {
  const cards = file.results.filter((r) => "items" in r);
  const failed = file.results.length - cards.length;
  const items = cards.flatMap((c) => c.items);
  const notes = [`judged ${cards.length} of ${file.cards} cards${failed ? `, ${failed} failed` : ""}`];
  if (file.eval === "year-fit") notes.push("only the tracks code left open: the score for all tracks is grade.ts's");
  const causes = tally(items.flatMap((i) => (typeof i.cause === "string" ? [i.cause] : [])));
  if (Object.keys(causes).length) notes.push(`the failures: ${listed(causes)}`);
  const noFact = items.filter((i) => i.status === "no-fact").length;
  if (noFact) notes.push(`${noFact} state no fact`);
  const asked = items.filter((i) => i.generic === "generic" || i.generic === "specific");
  if (asked.length) notes.push(`generic ${share(asked.filter((i) => i.generic === "generic").length, asked.length)}`);
  const noRows = items.filter((i) => i.noRows).length;
  if (noRows) notes.push(`${noRows} had no saved search rows`);
  const unseen = items.filter((i) => i.sourceNotVerifiable).length;
  if (unseen) notes.push(`${unseen} with a source not verifiable: the API didn't show what the search returned`);
  // Counted as unknown, so a real invention could be among them.
  const facts = items.flatMap((i) => (Array.isArray(i.facts) ? i.facts : []));
  const unproven = facts.filter((f) => f.downgraded && f.rawVerdict === "wrong").length;
  if (unproven) notes.push(`${unproven} facts called wrong without a usable source, counted as unknown: check them by hand`);
  // The web had the last word on these. Not dates: a row often has a reissue's.
  const contradicted = facts.filter((f) => f.rowVerdict === "contradicted" && f.kind !== "release-date" && ![f.verdict, f.rawVerdict].includes("wrong")).length;
  if (contradicted) notes.push(`${contradicted} facts contradicted by a saved Spotify row but not failed: check them by hand`);
  if (file.stopped) notes.push(`stopped early: ${file.stopped}`);

  const check = findAgreement(agreementDir, file.eval, file.judge);
  const { measure } = check ?? {};
  const gaps = check?.notJudged?.length ?? 0;
  const how = [
    check?.oneAtATime && "judged one at a time, not a whole card at once",
    gaps && `${gaps} labelled items never judged`,
    measure?.noRows && `${measure.noRows} of ${measure.labels} had no saved rows: trusting a Spotify row was not checked`,
  ].filter(Boolean).join("; ");
  // However good these numbers are, only the owner can say they are enough.
  notes.push(
    measure?.labels
      ? `checked against ${measure.labels} labels${how ? ` (${how})` : ""}: ${measure.badMissed} of ${measure.bad} bad missed and ${measure.badUnknown} unknown, ${measure.goodFlagged} of ${measure.good} good wrongly flagged and ${measure.goodUnknown} unknown; advisory until the owner decides`
      : "advisory, not checked against labels"
  );
  return notes;
}

// A judging of only the labelled notes says how good the judge is, not how
// good the run is: the sheet was loaded with suspected bad notes.
function readSheets(dir: string): string[] {
  const latest = latestFile(dir, "note-truth.sheet");
  if (!latest) return [];
  const file: JudgeFile = readJson(latest);
  const notes = file.results.reduce((n, r) => n + ("items" in r ? r.items.length : 0), 0);
  return [`  (${notes} labelled notes of sheet ${file.sheet} were judged, for agreement.ts: not a score of this run)`];
}

function readJudge(dir: string, name: string, agreementDir: string): Graded | null {
  const latest = latestFile(dir, name);
  if (!latest) return null;
  const file: JudgeFile = readJson(latest);
  return {
    eval: name,
    by: "judge",
    unit: file.unit,
    grader: `${file.judge.model} ${file.judge.rubricHash}`,
    items: file.results.flatMap((r) => ("items" in r ? r.items.map((i) => ({ ...i, id: r.id, trial: r.trial, trap: r.trap })) : [])),
    notes: judgeNotes(file, agreementDir),
  };
}

const percent = (s: any): string => (s?.rate == null ? (s?.text ?? "no data") : `${s.text}, ${Math.round(s.rate * 100)}%`);

// The two evals whose result is more than a count per status; the numbers are
// their own graders' (summarizeReliability, summarizeYearFit).
function summaryNotes(name: string, summary: any): string[] {
  if (name === "reliability" && summary?.all) {
    const { delivered, firstTryAccepted, ms, meanTokens, meanSearches, noEvidence } = summary.all;
    return [
      `delivered ${percent(delivered)}`,
      `first try ${percent(firstTryAccepted)} of those that handed something in`,
      ...(ms ? [`median ${Math.round(ms.median / 1000)}s, longest ${Math.round(ms.max / 1000)}s`] : []),
      ...(meanTokens ? [`mean tokens ${Math.round(meanTokens.in)} in, ${Math.round(meanTokens.out)} out; ${meanSearches} Spotify searches`] : []),
      ...(noEvidence ? [`${noEvidence} saved without evidence, not measured`] : []),
    ];
  }
  if (name === "year-fit" && summary?.all) {
    const rate = (g: any) => (g.fitRate == null ? g.text : `${g.text}, ${Math.round(g.fitRate * 100)}%`);
    return [`tracks that fit: plain ${rate(summary.plain)}, traps ${rate(summary.traps)}; ${summary.all.unsure} unsure`];
  }
  return [];
}

// grade.ts puts every run it was given in one of three lists. After --resume
// there are more runs, or a card where an error was. A person's file has only
// some of the lists, so it can't be checked.
function isOutOfDate(file: Partial<RunGrade> & Pick<RunGrade, "results">, entries: SavedEntry[]): boolean {
  const { results, noCard, notApplicable } = file;
  if (!noCard || !notApplicable) return false;
  // reliability grades the lost runs too, so none is left out as noCard
  const [runs, lost] = file.eval === "reliability" ? [everyRun(entries), []] : [entries, entries.filter((e) => !delivered(e))];
  return results.length + noCard.length + notApplicable.length !== runs.length || noCard.length !== lost.length;
}

// grade.ts's files, and a person's, which look the same.
function readGrades(file: string, entries: SavedEntry[] | null, graders: string): Graded | null {
  const raw = readJson(file);
  if (typeof raw.eval !== "string" || !Array.isArray(raw.results)) return null;
  const by = raw.grader === "person" ? "person" : "code";
  const traps = new Set((entries ?? []).filter(isTrap).map((e) => e.id));
  const items: Item[] = raw.results.map((r: any) => ({ ...r, trap: traps.has(r.id) }));
  const found = tally(raw.results.flatMap((r: any) => (r.findings ?? []).map((f: any) => f.kind)));
  const notes = summaryNotes(raw.eval, raw.summary);
  if (Object.keys(found).length) notes.push(`found: ${listed(found)}`);
  if (items.some((i) => i.status === "flagged")) notes.push("a person decides each flag");
  if (raw.unread?.length) notes.push(`${raw.unread.length} not read yet`);
  const outOfDate = (by === "code" && raw.rubricHash !== graders) || (entries !== null && isOutOfDate(raw, entries));
  return { eval: raw.eval, by, unit: by === "person" ? "songs" : raw.eval === "reliability" ? "runs" : "cards", grader: raw.rubricHash ?? null, items, notes, outOfDate };
}

// What --resume has yet to make. A run that ended in an error was made: it is
// counted as never delivered. Runs from before December 2026 have no plan.
function notMade(runDir: string, entries: SavedEntry[]): string | null {
  const file = (name: string) => path.join(runDir, name);
  if (!fs.existsSync(file("plan.json"))) return null;
  const { trials, cases }: { trials: number; cases: Case[] } = readJson(file("plan.json"));
  const planned = cases.flatMap((c) => Array.from({ length: trials }, (_, i) => `${c.id}#${i + 1}`));
  const made = new Set(entries.map((e) => `${e.id}#${trialOf(e)}`));
  const missing = planned.filter((run) => !made.has(run)).length;
  if (!missing) return null;
  const { stopped } = fs.existsSync(file("run.json")) ? readJson(file("run.json")) : {};
  return `${missing} of ${planned.length} planned runs were not made${stopped ? ` (${stopped})` : ""}`;
}

function readRun(arg: string, gradesDir: string, agreementDir: string, graders: string): Run {
  const name = path.basename(path.resolve(arg));
  const cards = [path.resolve(arg), path.join(RUNS_DIR, name)].map((d) => path.join(d, "cards.json")).find((f) => fs.existsSync(f));
  const entries: SavedEntry[] | null = cards ? readJson(cards) : null;
  const dir = path.join(gradesDir, name);
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json") && !f.includes(".judge-")).sort() : [];
  const graded = [
    ...files.map((f) => readGrades(path.join(dir, f), entries, graders)),
    ...JUDGES.map((j) => readJudge(dir, j, agreementDir)),
  ].filter((g) => g !== null);
  return { name, entries, graded, sheets: readSheets(dir), incomplete: cards && entries ? notMade(path.dirname(cards), entries) : null };
}

// --- one line per eval ------------------------------------------------------------------

const decidable = (items: Item[]) => items.filter((i) => i.status !== "no-fact");

function score(items: Item[], unit: string): string {
  const counted = decidable(items);
  if (!counted.length) return "no data";
  const counts = tally(counted.map((i) => i.status));
  const pointsOnly = !counts.pass && !counts.fail && Boolean(counts.clear || counts.flagged);
  // "pass 0 of 6" has to be said, not left out
  const shown = STATUSES.filter((s) => counts[s] || (s === "pass" && !pointsOnly));
  return `${shown.map((s) => `${s} ${share(counts[s] ?? 0, counted.length)}`).join("; ")} (${unit})`;
}

function line(g: Graded, lost: string): string {
  const traps = g.items.filter((i) => i.trap);
  const plain = g.items.filter((i) => !i.trap);
  const scores = traps.length ? `plain: ${score(plain, g.unit)} | traps: ${score(traps, g.unit)}` : score(g.items, g.unit);
  const by = g.by === "code" ? "" : ` (${g.by})`;
  return `  ${g.eval}${by}: ${[scores, lost, ...g.notes].join(" — ")}`;
}

function summarize(run: Run): Record<string, Record<string, Record<string, number | null>>> {
  const summary: Record<string, Record<string, Record<string, number | null>>> = {};
  for (const g of run.graded) {
    const items = decidable(g.items);
    // "0 failed" is no answer when every item is unknown
    const decided = items.some((i) => i.status !== "unknown");
    const count = (test: (i: Item) => boolean) => (decided ? items.filter(test).length : null);
    const rate = (status: string) => (decided ? items.filter((i) => i.status === status).length / items.length : null);
    // A card rejected once and then fixed is a fail as well, so a gate on lost
    // mixtapes needs this count.
    const lost = (i: Item) => Array.isArray(i.findings) && i.findings.some((f) => f.kind === "never-delivered");
    (summary[g.eval] ??= {})[g.by] = {
      ...Object.fromEntries(STATUSES.map((s) => [s, count((i) => i.status === s)])),
      total: items.length,
      passRate: rate("pass"),
      failRate: rate("fail"),
      ...(g.eval === "reliability" ? { neverDelivered: count(lost) } : {}),
    };
  }
  return summary;
}

// --- old and new --------------------------------------------------------------------------

function verdictOn(old: Item[], now: Item[]): "better" | "worse" | "same" | "mixed" {
  const part = (items: Item[], names: string[]) => items.filter((i) => names.includes(i.status)).length / items.length;
  const good = part(now, ["pass", "clear"]) - part(old, ["pass", "clear"]);
  const bad = part(now, ["fail", "flagged"]) - part(old, ["fail", "flagged"]);
  if (!good && !bad) {
    // a flag is a question to a person, a fail is an answer
    const failed = part(now, ["fail"]) - part(old, ["fail"]);
    return failed > 0 ? "worse" : failed < 0 ? "better" : "same";
  }
  // fewer failures only because some became unknown is no improvement
  const unknown = part(now, ["unknown"]) - part(old, ["unknown"]);
  if (good > 0 && bad <= 0 && unknown <= 0) return "better";
  return good <= 0 && bad >= 0 ? "worse" : "mixed";
}

function compareEval(now: Graded, old: Graded | undefined, lost: { now: Set<string>; old: Set<string> }): string[] {
  const name = `  ${now.eval}${now.by === "code" ? "" : ` (${now.by})`}`;
  if (!old) return [`${name}: the old run has no grades`];
  if (now.grader !== old.grader || (now.by === "code" && !now.grader)) {
    return [`${name}: not comparable, another grader (${old.grader ?? "not recorded"} then, ${now.grader ?? "not recorded"} now). Grade both runs with the same one.`];
  }
  const ids = (g: Graded) => new Set(decidable(g.items).map((i) => i.id));
  const [nowIds, oldIds] = [ids(now), ids(old)];
  const both = [...nowIds].filter((id) => oldIds.has(id));
  if (!both.length) return [`${name}: no case in common`];
  const of = (g: Graded, id: string) => decidable(g.items).filter((i) => i.id === id);
  const cases = both.map((id) => ({ id, verdict: verdictOn(of(old, id), of(now, id)) }));
  const counts = tally(cases.map((c) => c.verdict));
  const caveat = now.by === "person" ? ". Only fair if the same person read both" : "";
  const lines = [`${name}: ${both.length} cases in both. ${["better", "worse", "mixed", "same"].map((v) => `${counts[v] ?? 0} ${v}`).join(", ")}${caveat}`];
  const trials = (g: Graded, id: string) => new Set(of(g, id).map((i) => i.trial ?? 1)).size;
  for (const { id, verdict } of cases) {
    if (verdict === "same") continue;
    const noise = trials(old, id) === 1 || trials(now, id) === 1 ? " (one trial: may be noise)" : "";
    lines.push(`    ${verdict} ${id}: ${listed(tally(of(old, id).map((i) => i.status)))} -> ${listed(tally(of(now, id).map((i) => i.status)))}${noise}`);
  }
  const only = (a: Set<string>, b: Set<string>, gone: Set<string>, where: string) => {
    const missing = [...a].filter((id) => !b.has(id));
    if (missing.length) lines.push(`    left out, only graded in the ${where} run: ${missing.map((id) => (gone.has(id) ? `${id} (never delivered in the other)` : id)).join(", ")}`);
  };
  only(nowIds, oldIds, lost.old, "new");
  only(oldIds, nowIds, lost.now, "old");
  return lines;
}

// Why a run's numbers are not its last.
function notFinal(run: Run): string[] {
  const outOfDate = run.graded.filter((g) => g.outOfDate).map((g) => g.eval);
  return [
    ...(run.incomplete ? [`INCOMPLETE: ${run.incomplete}. Finish it with generate.ts --resume, then grade it again.`] : []),
    ...(outOfDate.length ? [`OUT OF DATE: ${outOfDate.join(", ")} graded before the run or the graders changed. Run grade.ts again.`] : []),
  ];
}

// --- the report ------------------------------------------------------------------------------

type Options = { run: string; old?: string; grades?: string; agreement?: string; graders?: string; thresholds?: Record<string, unknown> };

function report({ run: arg, old: oldArg, grades = GRADES_DIR, agreement = AGREEMENT_DIR, graders = RUBRIC_HASH, thresholds = {} }: Options): { ok: boolean; text: string } {
  const run = readRun(arg, grades, agreement, graders);
  if (!run.entries && !run.graded.length) throw new Error(`No run or grades called ${run.name}`);
  const lostIds = (r: Run) => new Set((r.entries ?? []).filter((e) => !delivered(e)).map((e) => e.id));
  // a failed try that --resume replaced happened all the same
  const tries = everyRun(run.entries ?? []);
  const lost = run.entries ? `${tries.filter((e) => !delivered(e)).length} of ${tries.length} runs never delivered` : "cards.json is missing, so never-delivered runs and traps are not known";

  const lines = [run.name, ...run.graded.map((g) => line(g, lost))];
  const missing = JUDGES.filter((j) => !run.graded.some((g) => g.by === "judge" && g.eval === j));
  if (missing.length) lines.push(`  not judged: ${missing.join(", ")}`);
  lines.push(...run.sheets);

  const gates = thresholds.report as Record<string, Rule> | undefined;
  const checks = gates ? checkThresholds(summarize(run), gates) : [];
  lines.push("", checks.length ? renderChecks(checks) : "No gates set.");

  if (oldArg) {
    const old = readRun(oldArg, grades, agreement, graders);
    const gone = { now: lostIds(run), old: lostIds(old) };
    lines.push("", `Compared with ${old.name}:`, ...notFinal(old).map((why) => `  ${why}`));
    for (const g of run.graded) lines.push(...compareEval(g, old.graded.find((o) => o.eval === g.eval && o.by === g.by), gone));
  }

  // all "unknown" is no measurement either
  const measured = run.graded.some((g) => g.items.some((i) => i.status !== "unknown" && i.status !== "no-fact"));
  const noCards = run.entries !== null && !run.entries.some(delivered);
  if (!measured) lines.push("", "NOTHING MEASURED: no grader has a result for this run.");
  else if (noCards) lines.push("", "NOTHING MEASURED: no card in this run.");
  const open = notFinal(run);
  for (const why of open) lines.push("", why);
  return { ok: measured && !noCards && !open.length && checks.every((c) => c.ok), text: lines.join("\n") };
}

if (import.meta.main) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: { old: { type: "string" }, grades: { type: "string" } } });
    const [run, extra] = positionals;
    if (!run || extra) throw new Error("Usage: report.ts <run> [--old <run>] [--grades <dir>]");
    const { ok, text } = report({ run, old: values.old, grades: values.grades, thresholds: readJson(path.join(import.meta.dirname, "thresholds.json")) });
    console.log(text);
    if (!ok) process.exitCode = 1;
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}

export { report };
