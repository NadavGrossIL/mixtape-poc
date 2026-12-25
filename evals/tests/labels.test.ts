// The labeling sheet: is the sample what it should be, does the sheet give
// nothing away, and does `compare` count right?

import test from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { RUNS_DIR, readJson } from "../util.ts";
import {
  LABELS, MIX, PATHS, SOURCE_RUNS,
  buildSheet, checkLabels, compareLabels, loadNotes, pickNotes, renderComparison, renderPage, verdictGroup,
} from "../graders/human/note-labels.ts";
import type { Label, LabelFile, NoteSheet } from "../graders/human/note-labels.ts";

const notes = () => loadNotes(RUNS_DIR, SOURCE_RUNS);
const template = () => fs.readFileSync(PATHS.template, "utf8");
const count = <T>(list: T[], key: (x: T) => string) => {
  const out: Record<string, number> = {};
  for (const x of list) out[key(x)] = (out[key(x)] ?? 0) + 1;
  return out;
};

const fixture = readJson(path.join(import.meta.dirname, "..", "fixtures", "labels.json"));
function small() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "labels-"));
  try {
    fs.mkdirSync(path.join(dir, "run-x"));
    for (const name of ["cards", "verdicts"]) {
      fs.writeFileSync(path.join(dir, "run-x", `${name}.json`), JSON.stringify(fixture[name]));
    }
    const all = loadNotes(dir, ["run-x"]);
    const { sheet, key } = buildSheet(all);
    const file: LabelFile = {
      sheet: sheet.id,
      labels: sheet.items.map((i) => ({ id: i.id, label: fixture.labels[i.note] as Label, comment: "" })),
    };
    return { all, sheet, key, file };
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
}

// --- the sample -----------------------------------------------------------------

test("40 notes in the planned mix, at most 2 from a card, none twice", () => {
  const picked = pickNotes(notes(), MIX);
  assert.strictEqual(picked.length, 40);
  assert.deepStrictEqual(count(picked, verdictGroup), { invented: 18, true: 12, unverifiable: 4, "not-checkable": 6 });
  assert.ok(Math.max(...Object.values(count(picked, (n) => `${n.run}/${n.entry}`))) <= 2);
  assert.strictEqual(new Set(picked.map((n) => n.note)).size, 40);
  assert.strictEqual(new Set(picked.map((n) => `${n.artist}/${n.title}`.toLowerCase())).size, 40, "one note per song");
  const kinds = count(picked.filter((n) => verdictGroup(n) === "not-checkable"), (n) => n.classification);
  assert.deepStrictEqual(kinds, { generic: 3, "specific-subjective": 3 });
});

test("the notes come from every run and from many prompts", () => {
  const picked = pickNotes(notes(), MIX);
  const runs = count(picked, (n) => n.run);
  assert.deepStrictEqual(Object.keys(runs).sort(), [...SOURCE_RUNS].sort());
  assert.ok(Math.max(...Object.values(runs)) <= 12, JSON.stringify(runs));
  assert.ok(new Set(picked.map((n) => n.prompt)).size >= 15);
});

test("the same notes come out whatever order they went in", () => {
  assert.deepStrictEqual(pickNotes(notes().reverse(), MIX), pickNotes(notes(), MIX));
});

test("the shown order doesn't group notes by verdict", () => {
  const groups = pickNotes(notes(), MIX).map(verdictGroup);
  let longest = 0, streak = 0;
  groups.forEach((g, i) => { streak = g === groups[i - 1] ? streak + 1 : 1; longest = Math.max(longest, streak); });
  // Messages here never name a verdict: this can fail while someone is labeling.
  assert.ok(longest <= 5, `${longest} in a row`);
  const first = groups.slice(0, 20).filter((g) => g === "invented").length;
  assert.ok(first >= 5 && first <= 13, "one group fills one half");
});

test("a sample that can't be filled is an error, not a smaller sample", () => {
  assert.throws(() => pickNotes(small().all, MIX), /not enough/);
});

// --- the files on disk ----------------------------------------------------------

test("the committed sheet, key and page are what the code makes now", () => {
  const { sheet, key } = buildSheet(pickNotes(notes(), MIX));
  assert.deepStrictEqual(readJson(PATHS.sheet), sheet);
  assert.deepStrictEqual(readJson(PATHS.key), key);
  assert.strictEqual(fs.readFileSync(PATHS.page, "utf8"), renderPage(sheet, template()));
});

test("the sheet and page say nothing about where a note came from or what the judge said", () => {
  const all = notes();
  const { sheet, key } = buildSheet(pickNotes(all, MIX));
  assert.deepStrictEqual(sheet.items.map((i) => i.id), Array.from({ length: 40 }, (_, i) => `n${String(i + 1).padStart(2, "0")}`));
  for (const item of sheet.items) {
    assert.deepStrictEqual(Object.keys(item), ["id", "artist", "title", "note", "prompt", "albumReleaseDateShown"]);
  }
  for (const text of [JSON.stringify(sheet), renderPage(sheet, template())]) {
    for (const n of all) {
      assert.ok(!text.includes(n.run) && !text.includes(n.entry), "a run or entry id leaked");
      assert.ok(!text.includes(n.reasoning) && !text.includes(JSON.stringify(n.reasoning).slice(1, -1)), "the judge's words leaked");
    }
  }
  // The notes are the curator's words; everything around them is ours.
  const ours = JSON.stringify({ ...sheet, items: [] }) + renderPage({ ...sheet, items: [] }, template());
  assert.doesNotMatch(ours, /invented|unverifiable|not-applicable|checkable|subjective|generic|judge|verdict|suspect|reasoning/i);

  assert.match(key.comment, /before/i);
  assert.deepStrictEqual(Object.keys(key.items[0]!), ["id", "run", "entry", "index"]);
});

// --- the page -------------------------------------------------------------------

test("the page loads nothing and note text can't break out of it", () => {
  const html = renderPage(small().sheet, template());
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /<(link|iframe)\b|\ssrc=(?!x onerror)|@import|\burl\(/i);
  assert.ok(!html.includes("<img"), "note text must be escaped");
  assert.strictEqual(html.match(/<\/script>/g)!.length, 2);
});

// Just enough of a browser to run the page's own script.
function openPage(sheet: NoteSheet, storage: unknown) {
  const html = renderPage(sheet, template());
  const [data, script] = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]!);
  const make = (): any => ({
    textContent: "", value: "", hidden: false, disabled: false, attrs: {} as Record<string, string>, on: {} as Record<string, (e?: any) => unknown>,
    setAttribute(k: string, v: string) { this.attrs[k] = v; },
    addEventListener(k: string, f: () => void) { this.on[k] = f; },
    focus() {}, select() {}, click() { return this.on.click?.(); },
  });
  const el: Record<string, any> = Object.fromEntries(ids.map((id) => [id, make()]));
  el.sheet.textContent = data;
  const doc = make();
  const saved: string[] = [];
  vm.runInNewContext(script!, {
    document: Object.assign(doc, {
      getElementById: (id: string) => el[id] ?? null,
      createElement: make,
      body: { append() {} },
    }),
    get localStorage() { if (!storage) throw new Error("blocked"); return storage; },
    navigator: {},
    Blob: class { constructor(parts: string[]) { saved.push(parts.join("")); } },
    URL: { createObjectURL: () => "blob:x", revokeObjectURL() {} },
    setTimeout: () => 0,
  });
  return { el, saved, key: (key: string, more = {}) => doc.on.keydown({ key, target: {}, preventDefault() {}, ...more }) };
}
const memory = () => {
  const kept = new Map<string, string>();
  return { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
};

test("labeling by key and by button, then downloading, gives a file compare accepts", () => {
  const { sheet } = small();
  const { el, key, saved } = openPage(sheet, memory());
  assert.strictEqual(el.note.textContent, sheet.items[0]!.note);
  assert.ok(el["search-note"].href.startsWith("https://www.google.com/search?q="));
  assert.ok(decodeURIComponent(el["search-note"].href).includes(sheet.items[0]!.title));
  el.comment.value = "looked it up";
  el.comment.on.input();
  key("2");
  assert.strictEqual(el.note.textContent, sheet.items[1]!.note, "an answer moves on");
  el["answer-true"].click();
  for (const k of ["3", "4", "1", "2", "4"]) key(k);
  assert.match(el.progress.textContent, /7 of 7/);
  el.download.click();
  const file = JSON.parse(saved[0]!);
  const checked = checkLabels(sheet, file);
  assert.deepStrictEqual([checked.problems, checked.missing], [[], []]);
  assert.deepStrictEqual(file.labels.map((l: any) => l.label), ["wrong", "true", "cant-tell", "no-fact", "true", "wrong", "no-fact"]);
  assert.strictEqual(file.labels[0].comment, "looked it up");
});

test("typing 1-4 in the comment, a shortcut or a held key is not an answer", () => {
  const { el, key } = openPage(small().sheet, memory());
  key("1", { target: el.comment });
  key("1", { metaKey: true });
  key("1", { repeat: true });
  assert.match(el.progress.textContent, /0 of 7/);
});

test("answers survive a reload, and back shows the earlier one", () => {
  const { sheet } = small();
  const storage = memory();
  openPage(sheet, storage).key("2");
  const again = openPage(sheet, storage);
  assert.match(again.el.progress.textContent, /1 of 7/);
  assert.strictEqual(again.el.note.textContent, sheet.items[1]!.note, "opens at the first note without an answer");
  again.el.back.click();
  assert.strictEqual(again.el["answer-wrong"].attrs["aria-pressed"], "true");
  assert.strictEqual(again.el["answer-true"].attrs["aria-pressed"], "false");
});

test("the page works without storage, says so, and copy falls back to a text box", async () => {
  const { el, key } = openPage(small().sheet, null);
  key("1");
  assert.match(el.progress.textContent, /1 of 7/);
  assert.strictEqual(el["storage-warning"].hidden, false);
  await el.copy.on.click();
  assert.strictEqual(el["copy-box"].hidden, false);
  assert.strictEqual(JSON.parse(el["copy-text"].value).labels[0].label, "true");
});

test("junk in storage is ignored", () => {
  for (const junk of ["{", "null", "[]", '{"n01":{"label":"constructor"}}', '{"n01":7}']) {
    const { el } = openPage(small().sheet, { getItem: () => junk, setItem() {} });
    assert.match(el.progress.textContent, /0 of 7/, junk);
  }
});

// --- compare --------------------------------------------------------------------

test("compare counts what the judge missed and what it wrongly flagged", () => {
  const { all, sheet, key, file } = small();
  const got = compareLabels(sheet, key, all, file);
  assert.deepStrictEqual(got.table, {
    true: { true: 1, wrong: 1, "cant-tell": 0, "no-fact": 0 },
    wrong: { true: 1, wrong: 0, "cant-tell": 1, "no-fact": 0 },
    "cant-tell": { true: 0, wrong: 0, "cant-tell": 0, "no-fact": 0 },
    "no-fact": { true: 0, wrong: 1, "cant-tell": 0, "no-fact": 2 },
  });
  assert.strictEqual(got.missed, 2);
  assert.strictEqual(got.wronglyFlagged, 2, "a note with no fact in it can't be invented");
  assert.strictEqual(got.disagreements.length, 4);

  const text = renderComparison(got);
  for (const reason of ["REASON-0", "REASON-1", "REASON-2", "REASON-6"]) assert.ok(text.includes(reason), reason);
  for (const reason of ["REASON-3", "REASON-4", "REASON-5"]) assert.ok(!text.includes(reason), reason);
  assert.doesNotMatch(text, /%|\brate\b/);
});

test("unfinished or invalid labels never reach a comparison", () => {
  const { all, sheet, key, file } = small();
  const change = (edit: (f: any) => void) => {
    const copy = structuredClone(file) as any;
    edit(copy);
    return copy;
  };
  const unset = change((f) => { f.labels[0].label = null; });
  const absent = change((f) => { f.labels.shift(); });
  for (const bad of [unset, absent]) {
    assert.deepStrictEqual(checkLabels(sheet, bad), { labels: checkLabels(sheet, bad).labels, problems: [], missing: ["n01"] });
    assert.strictEqual(checkLabels(sheet, bad).labels.size, 6);
    assert.throws(() => compareLabels(sheet, key, all, bad), /6 of 7 labelled/);
  }
  for (const [bad, why] of [
    [change((f) => { f.labels[0].id = "n99"; }), /n99/],
    [change((f) => { f.labels[0].label = "maybe"; }), /maybe/],
    [change((f) => { f.labels[1] = f.labels[0]; }), /twice/],
    [change((f) => { f.sheet = "other"; }), /another sheet/],
    [change((f) => { f.labels = "none"; }), /labels/],
    [null, /labels/],
  ] as const) {
    assert.match(checkLabels(sheet, bad).problems.join("\n"), why);
    assert.throws(() => compareLabels(sheet, key, all, bad), why);
  }
});

test("a key that no longer points at the same notes is an error", () => {
  const { all, sheet, key, file } = small();
  const moved = structuredClone(key);
  moved.items[0]!.index = moved.items[0]!.index === 0 ? 1 : 0;
  assert.throws(() => compareLabels(sheet, moved, all, file), /n01/);
});

test("the labels on the page are the labels compare knows", () => {
  for (const label of LABELS) assert.ok(template().includes(`id="answer-${label}"`), label);
});
