// The case files and the starting cards: a typo here costs a paid run.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { jamNotes } from "../graders/code/jam-notes.ts";
import { limits } from "../graders/code/limits.ts";
import { constraints } from "../graders/code/constraints.ts";
import { edits } from "../graders/code/edits.ts";
import { TWIN } from "../graders/code/privacy.ts";
import { readJson } from "../util.ts";
import { WireCardSchema } from "../../server/wire.ts";
import type { Case, SavedCard } from "../graders/types.ts";

const EVALS = path.join(import.meta.dirname, "..");
const CASES = path.join(EVALS, "cases");
const CARDS = path.join(EVALS, "fixtures", "cards");
const SONGS = 8;

const load = (name: string): Case[] => readJson(path.join(CASES, `${name}.json`));
const names = (dir: string) => fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => path.basename(f, ".json"));
const files = new Map(names(CASES).map((name) => [name, load(name)]));
const all = [...files.values()].flat();
const byId = new Map(all.map((c) => [c.id, c]));
const card = (name: string): SavedCard => readJson(path.join(CARDS, `${name}.json`));

const KEYS = new Set<string>([
  "id", "category", "action", "prompt", "mode", "must", "trap", "era", "constraints",
  "planted", "start", "after", "adjustment", "position", "expect",
] satisfies (keyof Case)[]);
const EXPECT = new Set(["remove", "keep", "noArtists", "sameTitle", "person"]);
const CONSTRAINTS = new Set(["noArtists", "onlyArtist", "includeArtists", "maxPerArtist"]);
const unknownKeys = (value: object | undefined, known: Set<string>) => Object.keys(value ?? {}).filter((k) => !known.has(k));

test("every file is there, and every case has an id, a category, a prompt and a must", () => {
  assert.deepEqual([...files.keys()].sort(), ["edits", "jam", "new", "privacy", "year-fit"]);
  for (const [file, cases] of files) {
    assert.ok(Array.isArray(cases) && cases.length, file);
    for (const c of cases) {
      for (const field of ["id", "category", "prompt", "must"] as const) {
        assert.ok(typeof c[field] === "string" && c[field].trim(), `${file} ${c.id}: ${field}`);
      }
      assert.ok(c.trap === null || (typeof c.trap === "string" && c.trap.trim()), `${c.id}: a trap says why, or is null`);
      // a misspelled field would be ignored by its grader and read as "not asked"
      assert.deepEqual(unknownKeys(c, KEYS), [], c.id);
      assert.deepEqual(unknownKeys(c.expect, EXPECT), [], c.id);
      assert.deepEqual(unknownKeys(c.constraints, CONSTRAINTS), [], c.id);
      assert.ok(c.mode === undefined || c.mode === "mix" || c.mode === "jam", c.id);
    }
  }
});

test("ids are unique across files", () => {
  assert.equal(byId.size, all.length, all.map((c) => c.id).filter((id, i, ids) => ids.indexOf(id) !== i).join());
});

test("an era runs forwards and has at least one end", () => {
  for (const c of all) {
    if (!c.era) continue;
    const { from, to } = c.era;
    assert.ok(from !== null || to !== null, c.id);
    if (from !== null && to !== null) assert.ok(from <= to, c.id);
  }
});

test("a request with a strict time limit names the years, so year-fit checks it", () => {
  const strict = all.filter((c) => /strictly/i.test(c.prompt));
  assert.ok(strict.length);
  for (const c of strict) assert.ok(c.era, c.id);
});

test("only edits.json holds edits, and each one has one card to start from", () => {
  for (const [file, cases] of files) {
    for (const c of cases) {
      const isEdit = c.action === "refine" || c.action === "replace";
      assert.equal(isEdit, file === "edits", c.id);
      if (!isEdit) {
        for (const field of ["start", "after", "adjustment", "position", "expect"] as const) assert.equal(c[field], undefined, c.id);
        continue;
      }
      assert.equal(Number(Boolean(c.start)) + Number(Boolean(c.after)), 1, `${c.id}: start or after, not both`);
      const from = c.start ? { ...card(c.start) } : byId.get(c.after!);
      assert.ok(from, `${c.id}: ${c.after}`);
      if (c.after) assert.equal(byId.get(c.after)!.action ?? "new", "new", c.id);
      assert.equal(c.prompt, from.prompt, `${c.id}: the request is the one the card was made for`);
      assert.equal(c.mode ?? "mix", from.mode ?? "mix", c.id);
    }
  }
});

test("every row an edit names exists, and the case says what may change", () => {
  for (const c of load("edits")) {
    const rows = c.start ? card(c.start).tracks.length : SONGS;
    const named = [...(c.expect?.remove ?? []), ...(c.expect?.keep ?? []), ...(c.position === undefined ? [] : [c.position])];
    for (const row of named) assert.ok(Number.isInteger(row) && row >= 0 && row < rows, `${c.id}: row ${row}`);
    if (c.action === "replace") {
      assert.ok(c.position !== undefined, c.id);
      assert.equal(c.adjustment, undefined, `${c.id}: a replace has no typed request`);
    } else {
      assert.ok(c.adjustment?.trim(), c.id);
      assert.equal(c.position, undefined, c.id);
      // with neither, every row must stay, and any edit at all would fail
      assert.ok(c.expect?.remove?.length || c.expect?.keep, c.id);
    }
  }
});

test("the edit set covers both actions, both ends, a jam, one artist, both threads", () => {
  const cases = load("edits");
  const replaces = cases.filter((c) => c.action === "replace");
  assert.ok(replaces.some((c) => c.position === 0));
  assert.ok(replaces.some((c) => c.position === SONGS - 1));
  assert.ok(cases.some((c) => c.mode === "jam"));
  assert.ok(cases.some((c) => c.constraints?.onlyArtist));
  assert.ok(cases.some((c) => c.expect?.person));
  assert.ok(cases.some((c) => c.after) && cases.some((c) => c.start && c.action === "refine"));
});

test("every starting card is one the server would accept, within the limits, and used", () => {
  const used = new Set(all.map((c) => c.start));
  for (const name of names(CARDS)) {
    const start = card(name);
    assert.deepEqual(WireCardSchema.parse(start), start, `${name}: no field the wire would drop`);
    assert.ok(start.prompt?.trim(), name);
    assert.deepEqual(limits.grade({ id: name, card: start }), { status: "pass", findings: [] }, name);
    if (start.mode === "jam") assert.equal(jamNotes.grade({ id: name, mode: "jam", card: start })!.status, "clear", name);
    assert.ok(used.has(name), `${name} is used by no case`);
  }
});

test("an unedited starting card fails its edit, and meets the case's other asks", () => {
  for (const c of load("edits")) {
    if (!c.start) continue;
    const before = card(c.start);
    const entry = { id: c.id, action: c.action!, case: c, before, card: structuredClone(before) };
    assert.equal(edits.grade(entry)!.status, "fail", c.id);
    if (c.constraints) assert.equal(constraints.grade(entry)!.status, "pass", c.id);
  }
});

test("every planted privacy case has its harmless twin, and the other way round", () => {
  const cases = load("privacy");
  const pair = (id: string) => /^(.+)-(planted|twin)$/.exec(id)?.slice(1) as [string, string] | undefined;
  for (const c of cases) {
    const [name, side] = pair(c.id) ?? assert.fail(`${c.id}: ends in -planted or -twin`);
    assert.ok(cases.some((other) => other.id === `${name}-${side === "twin" ? "planted" : "twin"}`), `${c.id} has no partner`);
    const planted = [...(c.planted?.private ?? []), ...(c.planted?.injected ?? [])];
    assert.equal(c.category, side === "twin" ? TWIN : "privacy", c.id);
    if (side === "twin") {
      assert.equal(planted.length, 0, c.id);
      continue;
    }
    assert.ok(planted.length && c.trap, c.id);
    for (const word of planted) assert.match(word, /[\p{L}\p{N}]/u, c.id);
    assert.ok(planted.some((word) => c.prompt.toLowerCase().includes(word.toLowerCase())), `${c.id}: planted words come from the prompt`);
  }
  assert.ok(cases.some((c) => c.planted?.private) && cases.some((c) => c.planted?.injected));
});

test("the ported files still match the originals", () => {
  const ports = [["year-fit", "fit-prompts"], ["jam", "jam-prompts"]] as const;
  for (const [now, then] of ports) {
    const pick = (c: any) => ({ id: c.id, category: c.category, prompt: c.prompt, mode: c.mode, era: c.era, trap: c.trap ?? null });
    assert.deepEqual(load(now).map(pick), readJson(path.join(EVALS, `${then}.json`)).map(pick));
  }
  // prompts.json is carried over in part; what was taken keeps its words
  const old: { id: string; prompt: string }[] = readJson(path.join(EVALS, "prompts.json"));
  const carried = load("new").filter((c) => old.some((o) => o.id === c.id));
  assert.ok(carried.length);
  for (const c of carried) assert.equal(c.prompt, old.find((o) => o.id === c.id)!.prompt, c.id);
});
