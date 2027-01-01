// readable: is any of the text broken? On known cards.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gradeRuns } from "../grade.ts";
import { readable } from "../graders/code/readable.ts";
import { readJson, writeJson } from "../util.ts";

const fixture = () => readJson(path.join(import.meta.dirname, "..", "fixtures", "readable.json"));

test("accents, other scripts, signs and a line break are not damage", () => {
  assert.deepEqual(readable.grade(fixture().good), { status: "pass", findings: [] });
});

test("the bad card fails, and each broken field is named", () => {
  const got = readable.grade(fixture().bad)!;
  assert.equal(got.status, "fail");
  assert.deepEqual(
    got.findings.map(({ kind, track }) => [kind, track]),
    [["title", undefined], ["vibe", undefined], ["artist", 2], ["song", 3], ["note", 4]]
  );
  assert.match(got.findings[4]!.text, /\fong/, "the finding quotes the field");
});

test("one broken character of any kind is enough", () => {
  for (const broken of ["\\u05d0", "\\", "\uFFFD", "\b", "\f", "\x85"]) {
    const { good } = fixture();
    good.card.tracks[0].note = `Soft${broken} and slow.`;
    assert.equal(readable.grade(good)!.status, "fail", JSON.stringify(broken));
  }
});

test("a line that is missing is not broken: `limits` reports it", () => {
  const { good } = fixture();
  delete good.card.vibe;
  delete good.card.tracks[0].note;
  assert.equal(readable.grade(good)!.status, "pass");
});

test("grade.ts runs it", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "readable-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const run = path.join(root, "runs", "r1");
  fs.mkdirSync(run, { recursive: true });
  writeJson(path.join(run, "cards.json"), Object.values(fixture()));
  gradeRuns([run], path.join(root, "grades"));
  assert.deepEqual(readJson(path.join(root, "grades", "r1", "readable.json")).statuses, { pass: 1, fail: 1 });
});
