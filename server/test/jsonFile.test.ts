// The stores' files go through these two functions. What must not happen: a
// damaged file replaced by an empty one, a half-written file, or a read that
// throws at boot or inside a request.

import test from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readJson, writeJson } from "../jsonFile.ts";

const dirs: string[] = [];
function freshFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mixtape-json-"));
  dirs.push(dir);
  return path.join(dir, "data.json");
}
test.after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

test("what was written is read back, and nothing else is left in the folder", () => {
  const file = freshFile();
  writeJson(file, { a: [1, "two"] });
  assert.deepStrictEqual(readJson(file), { a: [1, "two"] });
  assert.deepStrictEqual(fs.readdirSync(path.dirname(file)), ["data.json"]);
});

test("no file yet reads as nothing, without a warning", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  assert.strictEqual(readJson(freshFile()), undefined);
  assert.strictEqual(warn.mock.callCount(), 0);
});

test("a damaged file is kept as .bad, named once in a warning, and survives the next write", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const file = freshFile();
  const half = '{"2026-12-30":{"views":500';
  fs.writeFileSync(file, half);
  assert.strictEqual(readJson(file), undefined);
  assert.strictEqual(readJson(file), undefined);
  writeJson(file, {});
  assert.strictEqual(fs.readFileSync(`${file}.bad`, "utf8"), half);
  assert.strictEqual(warn.mock.callCount(), 1);
  assert.ok(String(warn.mock.calls[0]!.arguments[0]).includes(file));
});

test("a damaged file that can't be moved still reads as nothing", (t) => {
  t.mock.method(console, "warn", () => {});
  const file = freshFile();
  fs.writeFileSync(file, "{not json");
  fs.mkdirSync(`${file}.bad`); // a folder in the way: the move fails
  assert.strictEqual(readJson(file), undefined);
});

test("the file is private, even over a temporary file a crash left open to everyone", () => {
  const file = freshFile();
  fs.writeFileSync(`${file}.tmp`, "", { mode: 0o644 });
  writeJson(file, {});
  assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
});

test("a write that fails says so and leaves the old file whole", () => {
  const file = freshFile();
  writeJson(file, { kept: true });
  fs.mkdirSync(`${file}.tmp`); // a folder in the way: the write fails
  assert.throws(() => writeJson(file, { kept: false }));
  assert.deepStrictEqual(readJson(file), { kept: true });
});
