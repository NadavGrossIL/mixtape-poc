// Run a judge over a saved run. COSTS MONEY: about the sum it prints first.
//
// Usage:
//   node evals/graders/judge/run.ts <note-truth|request-fit|year-fit> <run dir>
//     --dry-run         print the estimate and stop: no key, no call
//     --max-cost <usd>  send no request that may take this file past the sum.
//                       A request can still use more than its estimate, and one
//                       that broke may be billed again by its automatic retry,
//                       so the end can be a little over, by one request at most
//     --limit <n>       judge n cards, then stop
//     --only <ids>      only these cases, separated by commas
//     --resume          go on with this eval's latest file: its failed cards
//                       are tried again, the judged ones are kept
//     --sheet <key>     note-truth only: judge just this run's notes in a
//                       labeling sheet's key (graders/human/note-sheet-key.json),
//                       to check the judge against the labels
//     --out <dir>       instead of evals/grades/ (a run that is not in git
//                       needs a folder outside this public repo)
//
// Writes <out>/<run>/<eval>.judge-<timestamp>.json after every card. A judging
// costs money and never comes out the same twice, so it is evidence: every one
// gets its own file. Never writes to a runs folder. With --sheet the name is
// <eval>.sheet.judge-<timestamp>.json: it is no judging of the whole run.
//
// Exit 1 when nothing was judged.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { RUNS_DIR, loadServerEnv, readJson, requireAnthropic } from "../../util.ts";
import { MODEL } from "../../../server/curator.ts";
import { readKey } from "../human/agreement.ts";
import type { CardEntry, SavedEntry } from "../types.ts";
import {
  CLIENT_OPTIONS, JUDGE_MODEL, addUsage, ask, buildRequest, costOf, delivered, isTrap, newMeter, noUsage, trialOf,
} from "./ask.ts";
import type { Ask, JudgeEval, JudgedItem, Reply, Usage } from "./ask.ts";
import { noteTruth } from "./note-truth.ts";
import { requestFit } from "./request-fit.ts";
import { yearFit } from "./year-fit.ts";

const GRADES_DIR = path.join(import.meta.dirname, "..", "..", "grades");
const JUDGES: JudgeEval[] = [noteTruth, requestFit, yearFit];
// This many failures in a row is our problem, not the cards'.
const MAX_FAILURES = 3;

type Ref = { id: string; trial: number };
type JudgedCard = Ref & { trap: boolean; category?: string; items: JudgedItem[]; notAsked?: number[]; usage: Usage; costUsd: number };
// Replies paid for before the card failed: --resume starts from them.
type SavedReply = { question: string; message: string; reply: Reply };
type FailedCard = Ref & { trap: boolean; error: string; errorClass: string; replies?: SavedReply[]; usage: Usage; costUsd: number };
type JudgeFile = {
  eval: string;
  run: string;
  unit: "notes" | "tracks";
  judge: { model: string; rubricHash: string };
  servedBy: string[]; // the model the API says answered
  curatorModel: string; // or "unknown (…)"
  startedAt: string;
  updatedAt: string;
  sheet?: string; // only this labeling sheet's notes were asked about
  cards: number; // cards this eval asks about, judged or not
  noCard: Ref[]; // never delivered
  notApplicable: Ref[];
  notAsked?: Ref[]; // with a sheet: cards with no note on it
  stopped?: string; // why the last session ended early
  usage: Usage; // all sessions, failed tries included
  costUsd: number; // an estimate from the price table, not a bill
  guessedUsd: number; // the part of it for requests that broke unreported
  results: (JudgedCard | FailedCard)[];
};

type Options = {
  judge: JudgeEval;
  runDir: string;
  out: string;
  client: () => any; // a function, so nothing looks for a key before it's needed
  judgeModel?: string;
  sheet?: unknown; // a labeling sheet's key
  only?: string[];
  limit?: number;
  dryRun?: boolean;
  maxCost?: number;
  resume?: boolean;
  now?: () => Date;
  log?: (line: string) => void;
};

const keyOf = (ref: { id: string; trial?: number }) => `${ref.id}#${trialOf(ref)}`;
const refOf = (entry: SavedEntry): Ref => ({ id: entry.id, trial: trialOf(entry) });
const usd = (x: number) => `$${x.toFixed(2)}`;

// Everything that makes it this judge and not another. Scores compare, and a
// check against labels holds, only while this stays the same.
function rubricHash(judge: JudgeEval): string {
  const requests = judge.questions.map((q) => buildRequest(q, "", []));
  return createHash("sha256").update(JSON.stringify([requests, judge.sample, judge.rules])).digest("hex").slice(0, 12);
}

function refuseRunsFolder(out: string, runDir: string) {
  for (const runs of [RUNS_DIR, path.dirname(runDir)]) {
    if (out === runs || out.startsWith(runs + path.sep)) throw new Error(`Refusing to write grades into a runs folder: ${out}`);
  }
}

// Runs made before run.json existed used whatever MODEL was then, which nobody
// wrote down. So say it's unknown, but still refuse today's MODEL as the judge:
// it is the likeliest one.
function curatorModelOf(runDir: string): { recorded: string; notAllowedToJudge: string } {
  const info = path.join(runDir, "run.json");
  const hasInfo = fs.existsSync(info);
  const model: string | undefined = hasInfo ? readJson(info).model : undefined;
  if (model) return { recorded: model, notAllowedToJudge: model };
  return { recorded: `unknown (${hasInfo ? "run.json names no model" : "the run has no run.json"})`, notAllowedToJudge: MODEL };
}

const bareModel = (model: string) => model.replace(/^anthropic[:/.]/, "");

function latestFile(dir: string, name: string): string | null {
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.startsWith(`${name}.judge-`) && f.endsWith(".json")) : [];
  return files.length ? path.join(dir, files.sort().at(-1)!) : null;
}

// Written beside and renamed, so a crash can't leave half of paid results.
function save(file: string, data: JudgeFile) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 2));
  fs.renameSync(`${file}.tmp`, file);
}

// A labeling sheet's notes in this run, as rows by card.
function readSheet(key: any, run: string, entries: SavedEntry[]): { name: string; rows: Map<string, number[]> } {
  if (typeof key?.sheet !== "string") throw new Error("This key doesn't name its sheet");
  const rows = new Map<string, number[]>();
  for (const [item, where] of readKey(key)) {
    if (where.run !== run) continue;
    const entry = entries.find((e) => keyOf(e) === keyOf(where));
    if (!entry || !delivered(entry) || !entry.card.tracks[where.index]) throw new Error(`${item} points at a note that isn't in ${run}`);
    rows.set(keyOf(where), [...(rows.get(keyOf(where)) ?? []), where.index].sort((a, b) => a - b));
  }
  if (!rows.size) throw new Error(`The sheet has no note from ${run}`);
  return { name: key.sheet, rows };
}

const errorClassOf = (err: any): string => err?.kind ?? err?.constructor?.name ?? "Error";

async function runJudge(options: Options): Promise<{ ok: boolean; file: string | null }> {
  const { judge, only, dryRun, resume } = options;
  const { judgeModel = JUDGE_MODEL, maxCost = Infinity, limit = Infinity, now = () => new Date(), log = console.log } = options;
  const runDir = path.resolve(options.runDir);
  const out = path.resolve(options.out);
  const run = path.basename(runDir);
  const grades = path.join(out, run);
  refuseRunsFolder(out, runDir);

  const curator = curatorModelOf(runDir);
  if (bareModel(curator.notAllowedToJudge) === bareModel(judgeModel)) {
    const why = curator.recorded === curator.notAllowedToJudge ? `The judge and the curator are both ${judgeModel}` : `The curator of this run is ${curator.recorded}, and may be ${judgeModel} too`;
    throw new Error(`${why}. A model can't judge its own cards.`);
  }

  // --- what there is to do
  const rubric = { model: judgeModel, rubricHash: rubricHash(judge) };
  const entries: SavedEntry[] = readJson(path.join(runDir, "cards.json"));
  const unknownId = only?.find((id) => !entries.some((e) => e.id === id));
  if (unknownId) throw new Error(`No case called ${unknownId} in ${run}`);

  if (options.sheet && judge !== noteTruth) throw new Error("--sheet is only for note-truth: the sheet holds notes");
  const sheet = options.sheet ? readSheet(options.sheet, run, entries) : null;
  const fileName = sheet ? `${judge.name}.sheet` : judge.name;

  const earlier = resume ? latestFile(grades, fileName) : null;
  if (resume && !earlier) throw new Error(`Nothing to resume: no ${fileName} judging in ${grades}`);
  const resumed: JudgeFile | null = earlier ? readJson(earlier) : null;
  if (resumed && (resumed.judge.model !== rubric.model || resumed.judge.rubricHash !== rubric.rubricHash)) {
    throw new Error(`${earlier} was judged by another model or rubric. Start a new file: run without --resume.`);
  }
  if (resumed && resumed.sheet !== sheet?.name) throw new Error(`${earlier} was judged for another sheet. Run without --resume.`);
  const tried = new Map((resumed?.results ?? []).map((r) => [keyOf(r), r]));
  const done = new Set((resumed?.results ?? []).filter((r) => "items" in r).map(keyOf));

  type Work = { entry: CardEntry; rows: number[]; notAsked: number[]; replies: SavedReply[]; estimate: number };
  const work: Work[] = [];
  const notApplicable: Ref[] = [];
  const notAsked: Ref[] = [];
  for (const entry of entries) {
    if (!delivered(entry) || done.has(keyOf(entry))) continue;
    const onSheet = sheet?.rows.get(keyOf(entry));
    if (sheet && !onSheet) {
      notAsked.push(refOf(entry));
      continue;
    }
    const rows = onSheet ?? judge.rows(entry, grades);
    if (!rows?.length) {
      notApplicable.push(refOf(entry));
      continue;
    }
    const failed = tried.get(keyOf(entry));
    const replies = (failed && "replies" in failed && failed.replies) || [];
    const toPay = Object.entries(judge.estimate(entry, rows)).filter(([question]) => !replies.some((r) => r.question === question));
    work.push({
      entry, rows, replies,
      notAsked: onSheet ? entry.card.tracks.map((_, i) => i).filter((i) => !rows.includes(i)) : [],
      estimate: toPay.reduce((sum, [, usage]) => sum + costOf(usage, judgeModel), 0),
    });
  }
  const todo = work.filter(({ entry }) => !only || only.includes(entry.id)).slice(0, limit);

  const started = now().toISOString();
  const data: JudgeFile = {
    eval: judge.name,
    run,
    unit: judge.unit,
    judge: rubric,
    servedBy: resumed?.servedBy ?? [],
    curatorModel: curator.recorded,
    startedAt: resumed?.startedAt ?? started,
    updatedAt: started,
    ...(sheet ? { sheet: sheet.name } : {}),
    cards: work.length + done.size,
    noCard: entries.filter((e) => !delivered(e)).map(refOf),
    notApplicable,
    ...(sheet ? { notAsked } : {}),
    usage: resumed?.usage ?? noUsage(),
    costUsd: resumed?.costUsd ?? 0,
    guessedUsd: resumed?.guessedUsd ?? 0,
    results: resumed?.results ?? [],
  };

  // --- say what it will cost
  const items = todo.reduce((n, { rows }) => n + rows.length, 0);
  const estimate = todo.reduce((sum, t) => sum + t.estimate, 0);
  log(
    `${judge.name} on ${run}: ${todo.length} of ${data.cards} cards to judge, ${items} ${judge.unit}` +
      `${done.size ? `, ${done.size} already judged` : ""}, ${data.noCard.length} never delivered, ${notApplicable.length + notAsked.length} not asked about`
  );
  if (sheet) log(`only the notes on labeling sheet ${sheet.name}: this is no score of the run`);
  log(`judge ${judgeModel}, rubric ${rubric.rubricHash}; curator model: ${curator.recorded}`);
  log(`estimate: about ${usd(estimate)}${todo.length ? `, ${usd(estimate / todo.length)} a card, $${(estimate / items).toFixed(3)} a ${judge.unit.slice(0, -1)}` : ""}. ` +
    (maxCost === Infinity ? "No cost limit set." : `Limit ${usd(maxCost)}, ${usd(data.costUsd)} already spent in this file.`));
  if (!todo.length) {
    log(done.size ? "Nothing left to judge." : "NOTHING JUDGED: no card here for this judge.");
    return { ok: done.size > 0, file: earlier };
  }
  if (dryRun) {
    log("Dry run: nothing was asked.");
    return { ok: true, file: null };
  }

  // --- judge, one card at a time
  const file = earlier ?? path.join(grades, `${fileName}.judge-${started.replace(/[:.]/g, "-")}.json`);
  if (!resumed && fs.existsSync(file)) throw new Error(`${file} already exists`);
  const client = options.client();
  let failures = 0;
  for (const { entry, rows, notAsked: left, replies: paid, estimate: expected } of todo) {
    if (data.costUsd + expected > maxCost) {
      data.stopped = `cost limit: ${usd(data.costUsd)} spent, the next card may take ${usd(expected)} of ${usd(maxCost)}. To go on: --resume with a higher --max-cost`;
      break;
    }
    const ref = refOf(entry);
    const meter = newMeter(judgeModel, maxCost - data.costUsd);
    const replies: SavedReply[] = [];
    const askOrReuse: Ask = async (q, message, n) => {
      const had = paid.find((r) => r.question === q.name && r.message === message);
      const reply = had?.reply ?? (await ask(client, meter, q, message, n));
      replies.push({ question: q.name, message, reply });
      return reply;
    };
    const before = tried.get(keyOf(ref)); // a card's cost is all its tries
    const bill = () => ({ usage: addUsage(before?.usage ?? noUsage(), meter.usage), costUsd: (before?.costUsd ?? 0) + meter.usd });
    let result: JudgedCard | FailedCard;
    try {
      const judged = await judge.judge(entry, rows, askOrReuse);
      const category = entry.case?.category ?? entry.category;
      result = { ...ref, trap: isTrap(entry), ...(category ? { category } : {}), items: judged, ...(left.length ? { notAsked: left } : {}), ...bill() };
      failures = 0;
      log(`  ${keyOf(ref)}: ${judged.map((i) => i.status).join(", ")} (${usd(meter.usd)})`);
    } catch (err: any) {
      const errorClass = errorClassOf(err);
      if (errorClass === "BadAnswer") replies.pop(); // the one that can't be used: ask it again
      result = { ...ref, trap: isTrap(entry), error: String(err?.message ?? err), errorClass, ...(replies.length ? { replies } : {}), ...bill() };
      failures++;
      log(`  ${keyOf(ref)}: FAILED, ${result.errorClass}: ${result.error}`);
    }
    // a retried card takes the place of its error
    const at = data.results.findIndex((r) => keyOf(r) === keyOf(ref));
    if (at === -1) data.results.push(result);
    else data.results[at] = result;
    data.usage = addUsage(data.usage, meter.usage);
    data.costUsd += meter.usd;
    data.guessedUsd += meter.guessedUsd;
    data.servedBy = [...new Set([...data.servedBy, ...meter.served])];
    data.updatedAt = now().toISOString();
    if ("errorClass" in result && result.errorClass === "CostLimit") data.stopped = `${result.error}. To go on: --resume with a higher --max-cost`;
    else if (failures === MAX_FAILURES) data.stopped = `${failures} cards failed in a row`;
    save(file, data);
    if ("items" in result) judge.pass?.(result, grades, `${judgeModel}, rubric ${rubric.rubricHash}`);
    if (data.stopped) break;
  }

  const judged = data.results.filter((r) => "items" in r).length;
  if (data.results.length) save(file, data); // the reason it stopped
  if (data.stopped) log(`STOPPED: ${data.stopped}. --resume goes on from here.`);
  log(`${judged} of ${data.cards} cards judged, ${data.results.length - judged} failed, about ${usd(data.costUsd)} spent`);
  if (!judged) log("NOTHING JUDGED.");
  else log("Advisory until the owner decides otherwise. To check it against labels: graders/human/agreement.ts");
  if (data.results.length) log(`-> ${file}`);
  return { ok: judged > 0, file: data.results.length ? file : null };
}

// --- CLI --------------------------------------------------------------------------------

function positive(name: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!(n > 0)) throw new Error(`--${name} needs a number above 0, not "${value}"`);
  return n;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: "string" },
      only: { type: "string" },
      limit: { type: "string" },
      "max-cost": { type: "string" },
      "dry-run": { type: "boolean" },
      resume: { type: "boolean" },
      sheet: { type: "string" },
    },
  });
  const [name, runDir, extra] = positionals;
  const judge = JUDGES.find((j) => j.name === name);
  if (!judge || !runDir || extra) {
    throw new Error(`Usage: run.ts <${JUDGES.map((j) => j.name).join("|")}> <run dir> [--out dir] [--only ids] [--limit n] [--dry-run] [--max-cost usd] [--resume] [--sheet key]`);
  }
  const { ok } = await runJudge({
    judge,
    runDir,
    sheet: values.sheet ? readJson(values.sheet) : undefined,
    out: values.out ?? GRADES_DIR,
    only: values.only?.split(",").map((id) => id.trim()).filter(Boolean),
    limit: positive("limit", values.limit),
    maxCost: positive("max-cost", values["max-cost"]),
    dryRun: values["dry-run"],
    resume: values.resume,
    client: () => {
      loadServerEnv();
      if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is missing: check server/.env");
      const Anthropic = requireAnthropic();
      return new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, ...CLIENT_OPTIONS });
    },
  });
  if (!ok) process.exitCode = 1;
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}

export { GRADES_DIR, latestFile, rubricHash, runJudge };
export type { FailedCard, JudgeFile, JudgedCard };
