// The reading list for replaced songs: gives nothing away, and reads back
// only what the person wrote.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { readJson } from "../util.ts";
import { buildSheet, readSheet } from "../graders/human/replace-fit.ts";
import { fixture, tempRun } from "./judge.fake.ts";

const sheet = () => buildSheet(fixture("replace-fit"));
const partOf = (text: string, word: string) => text.split(/^## /m).find((p) => p.includes(word))!;
const itemOf = (key: ReturnType<typeof sheet>["key"], id: string) => key.items.find((i) => i.id === id)!.item;

test("each song is shown with the request, the mixtape, the old song and both neighbours", () => {
  const { text, key } = sheet();
  assert.equal(key.items.length, 2);
  assert.deepEqual(key.noCard, [{ id: "case-lost", trial: 1 }]);
  const first = partOf(text, "New One");
  assert.match(first, /Old song: Ada Moss: Old One/);
  assert.match(first, /Plays after: nothing, it opens/);
  assert.match(first, /Plays before: Ada Moss: Second/);
  const middle = partOf(text, "songs for hills");
  assert.match(middle, /Plays after: Ada Moss: A\n/);
  assert.match(middle, /Plays before: Bo Lark: C\n/);
});

test("a replace that ended in an error is not read, even with a card", () => {
  const entries = fixture("replace-fit");
  entries[1].error = "quota";
  const { key } = buildSheet(entries);
  assert.deepEqual(key.items.map((i) => i.id), ["case-first-row"]);
  assert.deepEqual(key.noCard, [{ id: "case-middle-row", trial: 2 }, { id: "case-lost", trial: 1 }]);
});

test("nothing on the sheet hints at the answer", () => {
  assert.doesNotMatch(sheet().text, /case-|TRAP|MUST|NOTE-TEXT|trap|judge/);
});

test("text from a request can't write a verdict or a new song", () => {
  const { text, key } = sheet();
  assert.equal(text.match(/^## /gm)!.length, 2);
  assert.equal(text.match(/^Verdict:/gm)!.length, 2);
  assert.equal(readSheet("run-1", text, key).cards, 0);
});

test("verdicts are read back; an empty one is unread, not unknown", () => {
  const { text, key } = sheet();
  const item = itemOf(key, "case-middle-row");
  const filled = text.replace(new RegExp(`(## ${item}\\n[\\s\\S]*?\\nVerdict:)\\nComment:`), "$1 Fail\nComment: same singer again");
  const read = readSheet("run-1", filled, key);
  assert.deepEqual(read.results, [{ id: "case-middle-row", trial: 2, status: "fail", findings: [], comment: "same singer again" }]);
  assert.deepEqual(read.unread, [itemOf(key, "case-first-row")]);
  assert.deepEqual(read.statuses, { fail: 1 });
  assert.throws(() => readSheet("run-1", text.replace("Verdict:\n", "Verdict: maybe\n"), key), /maybe/);
  assert.throws(() => readSheet("run-1", text.replace(/## Song 2[\s\S]*/, ""), key), /missing/);
});

test("the command never overwrites a sheet, and reading an empty one fails", (t) => {
  const { runDir, out, grades } = tempRun(t, fixture("replace-fit"));
  const run = (...args: string[]) => spawnSync(process.execPath, [path.join(import.meta.dirname, "..", "graders", "human", "replace-fit.ts"), ...args, "--out", out], { encoding: "utf8" });
  assert.equal(run("sheet", runDir).status, 0);
  const again = run("sheet", runDir);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /already exists/);
  assert.equal(run("read", runDir).status, 1);
  const file = path.join(grades, "replace-fit.md");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replaceAll("Verdict:", "Verdict: pass"));
  assert.equal(run("read", runDir).status, 0);
  assert.deepEqual(readJson(path.join(grades, "replace-fit.json")).statuses, { pass: 2 });
});
