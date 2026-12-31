// The owner's list of who has been using the app. It is written inside the
// login, run and save requests, so the failure that matters is a full or
// read-only disk ending somebody's run.

import test from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeUsage } from "../usage.ts";

const dirs: string[] = [];
test.after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mixtape-usage-"));
  dirs.push(dir);
  let t = 1000;
  const open = () => makeUsage({ dir, now: () => t++ });
  return { dir, file: path.join(dir, ".usage.json"), usage: open(), reopen: open };
}

test("each event adds to its own count, and a restart remembers all of it", () => {
  const { usage, reopen } = fresh();
  usage.record("user1", "A. Friend", "login");
  usage.record("user1", null, "generation");
  usage.record("user1", null, "generation");
  usage.record("user1", null, "adjust");
  usage.record("user1", null, "save");
  const person = { id: "user1", name: "A. Friend", firstSeen: 1000, lastSeen: 1004, logins: 1, generations: 2, adjusts: 1, saves: 1 };
  assert.deepStrictEqual(usage.list(), [person]);
  assert.deepStrictEqual(reopen().list(), [person]);
});

test("the most recently active person comes first", () => {
  const { usage } = fresh();
  for (const id of ["a", "b", "a"]) usage.record(id, null, "generation");
  assert.deepStrictEqual(usage.list().map((u) => u.id), ["a", "b"]);
});

test("a damaged file reads as nobody yet, and is kept", (t) => {
  t.mock.method(console, "warn", () => {});
  const { file, usage } = fresh();
  fs.writeFileSync(file, '{"user1":{"name":"A.');
  assert.deepStrictEqual(usage.list(), []);
  usage.record("user2", "B. Friend", "login");
  assert.strictEqual(fs.readFileSync(`${file}.bad`, "utf8"), '{"user1":{"name":"A.');
});

test("junk in the file never becomes a count", () => {
  const { file, usage } = fresh();
  fs.writeFileSync(file, JSON.stringify({ x: "junk", user1: { name: 7, lastSeen: 5, logins: "many", saves: 2 } }));
  usage.record("user1", null, "login");
  assert.deepStrictEqual(usage.list(), [
    { id: "user1", name: null, firstSeen: 0, lastSeen: 1000, logins: 1, generations: 0, adjusts: 0, saves: 2 },
  ]);
});

test("a disk that can't be written warns once, and the counts go on in memory", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const { file } = fresh();
  fs.writeFileSync(file, "a file where the folder should be");
  const usage = makeUsage({ dir: file });
  usage.record("user1", "A. Friend", "generation");
  usage.record("user1", "A. Friend", "generation");
  assert.strictEqual(usage.list()[0]!.generations, 2);
  assert.strictEqual(warn.mock.callCount(), 1);
});
