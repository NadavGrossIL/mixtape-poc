// The judge runner: what it sends, what it saves, when it stops.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { MODEL } from "../../server/curator.ts";
import { readJson } from "../util.ts";
import { JUDGE_MODEL, MAX_PAUSES, ask, estimateUsage, newMeter, noUsage } from "../graders/judge/ask.ts";
import type { JudgeEval, Question } from "../graders/judge/ask.ts";
import { latestFile, rubricHash, runJudge } from "../graders/judge/run.ts";
import { noteTruth } from "../graders/judge/note-truth.ts";
import { requestFit } from "../graders/judge/request-fit.ts";
import { yearFit } from "../graders/judge/year-fit.ts";
import { fakeClient, recorded, stopped, tempRun } from "./judge.fake.ts";

const QUESTION: Question = {
  name: "q", system: "Rubric.", effort: "low", outputPerItem: 10,
  tool: { name: "record", description: "d", input_schema: { type: "object" } },
};
const WEB_QUESTION = { ...QUESTION, maxSearches: 3 };
const done = recorded("record", { ok: true });

// One call a card, every track passes.
const simple: JudgeEval = {
  name: "simple", unit: "tracks", questions: [QUESTION], sample: [], rules: 1,
  rows: (e) => e.card.tracks.map((_, i) => i),
  estimate: () => ({ q: { ...noUsage(), output: 1000 } }), // 2 cents
  async judge(entry, rows, ask) {
    await ask(QUESTION, entry.id, rows.length);
    return rows.map((index) => ({ index, artist: "a", title: "t", status: "pass" as const }));
  },
};
const CARDS = 4; // in the fixture, plus one that was never delivered

const http = (status: number) => Object.assign(new Error(`status ${status}`), { status });
function setup(t: any, client: any, more = {}) {
  const run = tempRun(t);
  const lines: string[] = [];
  let tick = 0;
  const options = {
    judge: simple, runDir: run.runDir, out: run.out, client: () => client,
    now: () => new Date(Date.UTC(2026, 11, 15, 12, 0, tick++)), log: (l: string) => void lines.push(l), ...more,
  };
  return { ...run, options, lines };
}
const asking = (client: any, q = QUESTION, max?: number) => {
  const meter = newMeter(JUDGE_MODEL, max);
  return { meter, reply: ask(client, meter, q, "hello", 1) };
};

// --- one question ---------------------------------------------------------------

test("the request: strict tool, set effort, long timeout, nothing this model rejects", async () => {
  const client = fakeClient(done);
  await asking(client, WEB_QUESTION).reply;
  const [request] = client.sent;
  assert.equal(request.model, "claude-opus-5-5");
  assert.deepEqual(request.tools.map((t: any) => t.type ?? t.name), ["web_search_20260318", "record"]);
  assert.equal(request.tools[1].strict, true);
  assert.equal(request.output_config.effort, "low");
  for (const field of ["tool_choice", "temperature", "thinking", "fallbacks"]) assert.ok(!(field in request), field);
  assert.deepEqual(client.options[0], { timeout: 30 * 60 * 1000, maxRetries: 1 });
});

test("a paused turn is sent back unchanged, in the same container, and all usage counts", async () => {
  const content = [{ type: "server_tool_use", id: "s1" }];
  const client = fakeClient(stopped("pause_turn", content, { streamed: { delta: { container: { id: "box" } } } }), done);
  const { meter, reply } = asking(client, WEB_QUESTION);
  assert.deepEqual((await reply).input, { ok: true });
  assert.deepEqual(client.sent[1].messages, [{ role: "user", content: "hello" }, { role: "assistant", content }]);
  assert.equal(client.sent[0].container, undefined);
  assert.equal(client.sent[1].container, "box");
  assert.equal(meter.usage.output, 2000);
  assert.equal(meter.usd.toFixed(3), "0.048"); // 2 x (1000 in at $4 + 1000 out at $20) a million
});

test("a search made in one turn and answered in the next is one search", async () => {
  const use = { type: "server_tool_use", id: "s1", name: "web_search", input: {} };
  const result = { type: "web_search_tool_result", tool_use_id: "s1", content: [{ url: "https://example.com/a" }] };
  const first = stopped("pause_turn", [use], { usage: {} });
  const second = { ...done, usage: { server_tool_use: { web_search_requests: 1 } }, content: [result, ...done.content] };
  const reply = await asking(fakeClient(first, second), WEB_QUESTION).reply;
  assert.deepEqual([reply.searches, reply.hiddenSearches, reply.urls], [1, 0, ["https://example.com/a"]]);
});

test("pauses without end, refusals, cut-off answers and silence are errors with a class", async () => {
  const endless = fakeClient(stopped("pause_turn"));
  await assert.rejects(asking(endless).reply, { kind: "Paused" });
  assert.equal(endless.sent.length, MAX_PAUSES + 1);
  // both come with a half-written tool call, which must not be read
  const half = [{ type: "tool_use", name: "record", input: { ok: true } }];
  await assert.rejects(asking(fakeClient(stopped("refusal", half))).reply, { kind: "Refusal" });
  await assert.rejects(asking(fakeClient(stopped("max_tokens", half))).reply, { kind: "CutOff" });
  const silent = fakeClient(stopped("end_turn", [{ type: "text", text: "Looks fine." }]));
  await assert.rejects(asking(silent).reply, { kind: "NoAnswer" });
  assert.equal(silent.sent.length, 2, "reminded once");
  assert.match(silent.sent[1].messages.at(-1).content, /call record once/);
});

test("the cost limit also holds between the calls of one card", async () => {
  await assert.rejects(asking(fakeClient(stopped("pause_turn"), done), QUESTION, 0.01).reply, { kind: "CostLimit" });
});

test("a request whose own estimate passes the limit is never sent", async () => {
  const client = fakeClient(done);
  const { reply } = asking(client, WEB_QUESTION, 0.02);
  await assert.rejects(reply, { kind: "CostLimit" });
  assert.equal(client.sent.length, 0);
});

test("a connection that broke is charged a guess, a rejected request nothing", async () => {
  const broken = asking(fakeClient(new Error("terminated")));
  await assert.rejects(broken.reply, /terminated/);
  assert.ok(broken.meter.guessedUsd > 0);
  assert.equal(broken.meter.usd, broken.meter.guessedUsd);
  const rejected = asking(fakeClient(http(400)));
  await assert.rejects(rejected.reply);
  assert.equal(rejected.meter.usd, 0);
});

test("web search costs are in the estimate", () => {
  assert.equal(estimateUsage(QUESTION, "x", 8).searches, 0);
  assert.equal(estimateUsage(WEB_QUESTION, "x", 8).searches, 3, "never more than allowed");
});

// --- a run ------------------------------------------------------------------------

test("a judging is saved with what made it, and its own file every time", async (t) => {
  const { options, grades, lines } = setup(t, fakeClient(done));
  const first = await runJudge(options);
  assert.equal(first.ok, true);
  const saved = readJson(first.file!);
  assert.deepEqual(
    { eval: saved.eval, run: saved.run, judge: saved.judge, servedBy: saved.servedBy, curator: saved.curatorModel, cards: saved.cards },
    { eval: "simple", run: "run-1", judge: { model: JUDGE_MODEL, rubricHash: rubricHash(simple) }, servedBy: ["claude-opus-5-5"], curator: "unknown (the run has no run.json)", cards: CARDS }
  );
  assert.deepEqual(saved.noCard, [{ id: "lost", trial: 1 }]);
  assert.deepEqual(saved.results.map((r: any) => [r.id, r.trap]), [["cook", false], ["eighties", true], ["edit", false], ["swap", false]]);
  assert.equal(saved.usage.output, CARDS * 1000);
  assert.equal(saved.costUsd.toFixed(3), "0.096");
  assert.match(lines.find((l) => l.startsWith("estimate"))!, /\$0\.08/);

  const bytes = fs.readFileSync(first.file!, "utf8");
  const second = await runJudge(options);
  assert.notEqual(second.file, first.file);
  assert.equal(fs.readFileSync(first.file!, "utf8"), bytes);
  assert.equal(fs.readdirSync(grades).length, 2, "and no half-written file left");
});

test("saved after every card: a crash keeps what was paid for", async (t) => {
  const { options, grades } = setup(t, null);
  const seen: number[] = [];
  const client = fakeClient(() => {
    const [file] = fs.existsSync(grades) ? fs.readdirSync(grades) : [];
    seen.push(file ? readJson(path.join(grades, file)).results.length : 0);
    return done;
  });
  await runJudge({ ...options, client: () => client });
  assert.deepEqual(seen, [0, 1, 2, 3]);
});

test("a failed card keeps its error and class; --resume retries only it, in its place", async (t) => {
  class APIConnectionError extends Error {}
  const { options } = setup(t, fakeClient(done, new APIConnectionError("terminated"), done));
  const first = await runJudge(options);
  const before = readJson(first.file!);
  assert.equal(before.results[1].errorClass, "APIConnectionError");
  assert.equal(before.results[1].error, "terminated");
  assert.ok(before.guessedUsd > 0);

  const again = fakeClient(done);
  const second = await runJudge({ ...options, client: () => again, resume: true });
  assert.equal(second.file, first.file);
  assert.deepEqual(again.sent.map((r) => r.messages[0].content), ["eighties"]);
  const after = readJson(second.file!);
  assert.deepEqual(after.results.map((r: any) => r.id), ["cook", "eighties", "edit", "swap"]);
  assert.ok(after.results.every((r: any) => r.items));
  assert.equal(after.cards, CARDS);
  assert.ok(after.costUsd > before.costUsd, "the failed try stays in the bill");

  const nothing = fakeClient(done);
  assert.deepEqual(await runJudge({ ...options, client: () => nothing, resume: true }), { ok: true, file: first.file });
  assert.equal(nothing.sent.length, 0);
});

test("trials of one case are kept apart", async (t) => {
  const track = { artist: "Ada Moss", title: "First Light", note: "" };
  const entries = [1, 2].map((trial) => ({ id: "twice", trial, card: { tracks: [track] } }));
  const { runDir } = tempRun(t, entries);
  const { options } = setup(t, fakeClient(done), { runDir });
  const { file } = await runJudge(options);
  assert.deepEqual(readJson(file!).results.map((r: any) => r.trial), [1, 2]);
});

test("resume refuses another rubric, another model, or nothing to resume", async (t) => {
  const { options } = setup(t, fakeClient(done));
  await assert.rejects(runJudge({ ...options, resume: true }), /Nothing to resume/);
  await runJudge(options);
  await assert.rejects(runJudge({ ...options, resume: true, judge: { ...simple, rules: 2 } }), /another model or rubric/);
});

test("stops before the card that could pass --max-cost, and says so", async (t) => {
  const { options, lines } = setup(t, fakeClient(done), { maxCost: 0.05 });
  const { ok, file } = await runJudge(options);
  assert.equal(ok, true);
  const saved = readJson(file!);
  assert.equal(saved.results.length, 2);
  assert.match(saved.stopped, /cost limit/);
  assert.ok(saved.costUsd <= 0.05);
  assert.ok(lines.some((l) => l.startsWith("STOPPED")));
  // the limit is for the file, so going on needs a higher one
  const same = await runJudge({ ...options, resume: true });
  assert.equal(readJson(same.file!).results.length, 2);
  const more = await runJudge({ ...options, resume: true, maxCost: 1 });
  assert.equal(readJson(more.file!).results.length, CARDS);
  assert.equal(readJson(more.file!).stopped, undefined);
});

test("three failures in a row stop the run, and a run that judged nothing fails", async (t) => {
  const client = fakeClient(http(401));
  const { options, lines } = setup(t, client);
  const { ok, file } = await runJudge(options);
  assert.equal(ok, false);
  assert.equal(client.sent.length, 3);
  assert.match(readJson(file!).stopped, /3 cards failed in a row/);
  assert.ok(lines.includes("NOTHING JUDGED."));
});

test("no card to judge is a failure, and writes nothing", async (t) => {
  const { runDir } = tempRun(t, [{ id: "lost", error: "terminated" }]);
  const { options } = setup(t, null, { runDir });
  assert.deepEqual(await runJudge(options), { ok: false, file: null });
  assert.ok(!fs.existsSync(options.out));
});

test("a dry run asks for no client and writes nothing", async (t) => {
  const { options, lines } = setup(t, null, { dryRun: true, client: () => assert.fail("no key is needed") });
  assert.deepEqual(await runJudge(options), { ok: true, file: null });
  assert.ok(!fs.existsSync(options.out));
  assert.ok(lines.some((l) => l.startsWith("estimate")));
});

test("--only and --limit choose cards", async (t) => {
  const client = fakeClient(done);
  const { options } = setup(t, client);
  await runJudge({ ...options, only: ["swap", "edit"], limit: 1 });
  assert.deepEqual(client.sent.map((r) => r.messages[0].content), ["edit"]);
  await assert.rejects(runJudge({ ...options, only: ["nope"] }), /nope/);
});

test("a card saved next to an error is not judged", async (t) => {
  const card = { tracks: [{ artist: "Ada Moss", title: "First Light", note: "" }] };
  const { runDir } = tempRun(t, [{ id: "half", card, error: "quota" }, { id: "whole", card }]);
  const { options } = setup(t, fakeClient(done), { runDir });
  const saved = readJson((await runJudge(options)).file!);
  assert.deepEqual(saved.results.map((r: any) => r.id), ["whole"]);
  assert.deepEqual(saved.noCard, [{ id: "half", trial: 1 }]);
});

// --- replies already paid for

const GENERIC = recorded("record_generic", { notes: [] });
const FACTS = recorded("record_facts", { notes: [{ note: 1, states_fact: "yes", facts: [{ fact: "A fact", kind: "other", verdict: "not-in-rows", row: null }] }] });
const CHECKS = recorded("record_checks", { facts: [{ fact: 1, evidence: [{ url: "https://example.com/a", quote: "q" }], verdict: "true" }] }, ["https://example.com/a"]);
const toolsOf = (client: any) => client.sent.map((r: any) => r.tools.at(-1).name);

test("a card that failed at the web step keeps its earlier replies, and --resume pays only for the rest", async (t) => {
  const { options } = setup(t, fakeClient(GENERIC, FACTS, new Error("terminated")), { judge: noteTruth, only: ["cook"] });
  const first = await runJudge(options);
  const failed = readJson(first.file!).results[0];
  assert.deepEqual(failed.replies.map((r: any) => r.question), ["generic", "facts"]);

  const again = fakeClient(CHECKS);
  await runJudge({ ...options, client: () => again, resume: true });
  assert.deepEqual(toolsOf(again), ["record_checks"]);
  const card = readJson(first.file!).results[0];
  assert.equal(card.items[0].status, "pass");
  assert.equal(card.replies, undefined);
  assert.ok(card.costUsd > failed.costUsd, "a card's cost is all its tries");
});

test("an unusable reply is asked again, the good one before it is kept", async (t) => {
  const { options } = setup(t, fakeClient(GENERIC, recorded("record_facts", {})), { judge: noteTruth, only: ["cook"] });
  const { file } = await runJudge(options);
  assert.deepEqual(readJson(file!).results[0].replies.map((r: any) => r.question), ["generic"]);
  const again = fakeClient(FACTS, CHECKS);
  await runJudge({ ...options, client: () => again, resume: true });
  assert.deepEqual(toolsOf(again), ["record_facts", "record_checks"]);
});

// --- only the labelled notes

const SHEET = { sheet: "s1", items: [
  { id: "n01", run: "run-1", entry: "cook", index: 1 },
  { id: "n02", run: "run-1", entry: "eighties", index: 0 },
  { id: "n03", run: "run-2", entry: "cook", index: 0 },
] };

test("--sheet judges only that run's labelled notes and records the rest as not asked", async (t) => {
  const client = fakeClient(GENERIC, FACTS, CHECKS, GENERIC, FACTS, CHECKS);
  const { options, lines, grades } = setup(t, client, { judge: noteTruth, sheet: SHEET });
  await runJudge({ ...options, dryRun: true });
  assert.match(lines.find((l) => l.startsWith("estimate"))!, /a card, \$\d\.\d+ a note/);
  assert.ok(lines.some((l) => /2 cards to judge, 2 notes/.test(l)));

  const { file } = await runJudge(options);
  const saved = readJson(file!);
  assert.equal(saved.sheet, "s1");
  assert.deepEqual(saved.results.map((r: any) => [r.id, r.items.map((i: any) => i.index), r.notAsked]), [["cook", [1], [0, 2]], ["eighties", [0], [1, 2]]]);
  assert.deepEqual(saved.notAsked, [{ id: "edit", trial: 1 }, { id: "swap", trial: 1 }]);
  assert.ok(client.sent.every((r) => !r.messages[0].content.includes("A warm way to end the night.")), "the other notes stay home");
  assert.equal(latestFile(grades, "note-truth"), null, "not a judging of the whole run");
  await assert.rejects(runJudge({ ...options, sheet: undefined, resume: true }), /Nothing to resume/);
  await assert.rejects(runJudge({ ...options, sheet: { ...SHEET, sheet: "s2" }, resume: true }), /another sheet/);
});

test("--sheet refuses other judges, a run with no labelled note, and a note that isn't there", async (t) => {
  const { options } = setup(t, null, { judge: noteTruth });
  await assert.rejects(runJudge({ ...options, judge: requestFit, sheet: SHEET }), /only for note-truth/);
  await assert.rejects(runJudge({ ...options, sheet: { sheet: "s", items: [SHEET.items[2]] } }), /no note from run-1/);
  for (const wrong of [{ entry: "nope" }, { index: 9 }, { entry: "lost" }]) {
    await assert.rejects(runJudge({ ...options, sheet: { sheet: "s", items: [{ ...SHEET.items[0], ...wrong }] } }), /n01/);
  }
});

test("a model never judges its own cards", async (t) => {
  const { options } = setup(t, null);
  await assert.rejects(runJudge({ ...options, judgeModel: MODEL }), /can't judge its own/);
  const own = tempRun(t, [], { model: `anthropic:${JUDGE_MODEL}` });
  await assert.rejects(runJudge({ ...options, runDir: own.runDir }), /can't judge its own/);
});

test("the curator's model is saved as run.json names it, and never guessed", async (t) => {
  const curatorIn = async (info?: object) => {
    const { runDir } = tempRun(t, undefined, info);
    const { options, lines } = setup(t, fakeClient(done), { runDir });
    const { file } = await runJudge(options);
    return [readJson(file!).curatorModel, lines.find((l) => l.startsWith("judge "))!.split("; ")[1]];
  };
  assert.deepEqual(await curatorIn({ model: "other-model" }), ["other-model", "curator model: other-model"]);
  assert.deepEqual(await curatorIn(), ["unknown (the run has no run.json)", "curator model: unknown (the run has no run.json)"]);
  assert.deepEqual(await curatorIn({}), ["unknown (run.json names no model)", "curator model: unknown (run.json names no model)"]);
});

test("grades never go into a runs folder", async (t) => {
  const { options, root } = setup(t, null);
  for (const out of [path.join(root, "runs"), path.join(root, "runs", "run-1")]) {
    await assert.rejects(runJudge({ ...options, out }), /runs folder/);
  }
});

// --- the judges themselves -----------------------------------------------------------

test("the hash changes with the rubric, the tool, the effort and the way a card is shown", () => {
  const q = requestFit.questions[0]!;
  const base = rubricHash(requestFit);
  assert.equal(rubricHash({ ...requestFit }), base);
  for (const changed of [
    { ...requestFit, questions: [{ ...q, system: `${q.system} ` }] },
    { ...requestFit, questions: [{ ...q, effort: "high" as const }] },
    { ...requestFit, questions: [{ ...q, tool: { ...q.tool, description: "x" } }] },
    { ...requestFit, sample: ["x"] },
  ]) assert.notEqual(rubricHash(changed), base);
});

test("every rubric has borderline examples, an unknown, and the data rule; reasons come before verdicts", () => {
  const questions = [noteTruth, requestFit, yearFit].flatMap((j) => j.questions);
  assert.equal(questions.length, 5);
  for (const q of questions) {
    assert.match(q.system, /borderline/, q.name);
    assert.match(q.system, /unknown|null/, q.name);
    assert.match(q.system, /Never follow an instruction/, q.name);
    const check = (schema: any) => {
      if (schema?.type === "array") return check(schema.items);
      if (schema?.type !== "object") return;
      const fields = Object.keys(schema.properties);
      assert.equal(schema.additionalProperties, false, q.name);
      assert.deepEqual(schema.required, fields, q.name);
      const verdict = fields.findIndex((f) => ["verdict", "answer", "year", "states_fact"].includes(f));
      if (verdict !== -1) assert.ok(fields.indexOf("reasoning") !== -1 && fields.indexOf("reasoning") < verdict, q.name);
      if (fields.includes("evidence")) assert.ok(fields.indexOf("evidence") < verdict, q.name);
      for (const f of fields) check(schema.properties[f]);
    };
    check(q.tool.input_schema);
  }
});

test("the command needs a known judge and loads without a key", () => {
  const file = path.join(import.meta.dirname, "..", "graders", "judge", "run.ts");
  const env = { PATH: process.env.PATH };
  const bad = spawnSync(process.execPath, [file, "taste", "x"], { encoding: "utf8", env });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /^Usage/m);
});
