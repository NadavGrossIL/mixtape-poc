// The answer key for the note-truth judge: the owner labels 40 saved liner
// notes by hand, then `compare` shows where the old judge (judge.ts) differs.
//
// Usage:
//   node evals/graders/human/note-labels.ts sheet
//   node evals/graders/human/note-labels.ts compare <note-labels.json>
//
// `sheet` writes note-sheet.json, note-sheet.html (open this one) and
// note-sheet-key.json beside this file. `compare` only prints.
//
// Labels count as a check on the judge only if the person hadn't seen its
// answer. So nothing in the sheet or the page says where a note came from, and
// `compare` prints no verdict until every note has a label.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { RUNS_DIR, readJson, writeJson } from "../../util.ts";
import type { SavedEntry } from "../types.ts";

const PATHS = {
  sheet: path.join(import.meta.dirname, "note-sheet.json"),
  key: path.join(import.meta.dirname, "note-sheet-key.json"),
  page: path.join(import.meta.dirname, "note-sheet.html"),
  template: path.join(import.meta.dirname, "note-sheet.template.html"),
};

// Named, not scanned: the sheet is public, and a runs folder can hold runs
// that aren't in git. A later run must not change a sheet already labeled.
const SOURCE_RUNS = [
  "2026-08-17T07-36-33-768Z",
  "2026-08-18T07-45-44-348Z",
  "2026-08-23T05-29-26-094Z",
  "2026-08-24T20-12-17-089Z",
  "2026-08-31T07-39-24-499Z",
];

// What the old judge said, in four groups.
type Group = "invented" | "true" | "unverifiable" | "not-checkable";

// Loaded with suspected bad notes: a fair sample would hold about 4 of them,
// too few to learn what the judge gets wrong. That is why only counts are
// reported. Scarcest first, so a common group can't use up a rare one's cards.
type Part = { group: Group; classification?: string; take: number };
const MIX: Part[] = [
  { group: "not-checkable", classification: "generic", take: 3 },
  { group: "unverifiable", take: 4 },
  { group: "not-checkable", classification: "specific-subjective", take: 3 },
  { group: "invented", take: 18 },
  { group: "true", take: 12 },
];
const MAX_PER_CARD = 2;

const LABELS = ["true", "wrong", "cant-tell", "no-fact"] as const;
type Label = (typeof LABELS)[number];

const LABEL_FOR: Record<Group, Label> = {
  true: "true",
  invented: "wrong",
  unverifiable: "cant-tell",
  "not-checkable": "no-fact",
};

type JudgedNote = {
  run: string;
  entry: string;
  index: number; // from 0
  artist: string;
  title: string;
  note: string;
  prompt: string;
  albumReleaseDateShown: string | null;
  classification: string;
  verification: string;
  reasoning: string;
};

type SheetItem = {
  id: string;
  artist: string;
  title: string;
  note: string;
  prompt: string;
  // What Spotify's album data said when the card was made. Can be a reissue's
  // date, so it is context and not proof. null: the older runs didn't save it.
  albumReleaseDateShown: string | null;
};
type NoteSheet = { id: string; items: SheetItem[] };
type SheetKey = {
  comment: string;
  sheet: string;
  items: { id: string; run: string; entry: string; index: number }[];
};
type LabelFile = { sheet: string; labels: { id: string; label: Label | null; comment?: string }[] };

// --- the sample -----------------------------------------------------------------

// A saved verdict as judge.ts wrote it. A card it failed on has no `notes`.
type SavedVerdicts = {
  id: string;
  notes?: { index: number; note: string; classification: string; verification: string; reasoning: string }[];
};

function loadNotes(runsDir: string, runs: string[]): JudgedNote[] {
  return runs.flatMap((run) => {
    const cards: SavedEntry[] = readJson(path.join(runsDir, run, "cards.json"));
    const verdicts: SavedVerdicts[] = readJson(path.join(runsDir, run, "verdicts.json"));
    const byId = new Map(cards.map((entry) => [entry.id, entry]));
    return verdicts.flatMap((judged) =>
      (judged.notes ?? []).map((v) => {
        const entry = byId.get(judged.id);
        const track = entry?.card?.tracks[v.index];
        if (!track || track.note !== v.note) {
          throw new Error(`${run} ${judged.id}: verdict ${v.index} is not about the note on the card`);
        }
        return {
          run,
          entry: judged.id,
          index: v.index,
          artist: track.artist,
          title: track.title,
          note: v.note,
          prompt: entry?.prompt ?? "",
          albumReleaseDateShown: track.shownReleaseDate ?? null,
          classification: v.classification,
          verification: v.verification,
          reasoning: v.reasoning,
        };
      })
    );
  });
}

function verdictGroup(n: JudgedNote): Group {
  if (n.classification !== "specific-checkable") return "not-checkable";
  if (n.verification === "true" || n.verification === "invented" || n.verification === "unverifiable") {
    return n.verification;
  }
  throw new Error(`${n.run} ${n.entry} ${n.index}: unknown verdict ${n.verification}`);
}

const sha = (text: string) => crypto.createHash("sha256").update(text).digest("hex");
// A fixed shuffle: random-looking, and the same on every machine.
const shuffleKey = (use: string, n: JudgedNote) => sha(`${use}|${n.run}|${n.entry}|${n.index}`);

function pickNotes(all: JudgedNote[], mix: Part[]): JudgedNote[] {
  const picked: JudgedNote[] = [];
  const same = (value: (n: JudgedNote) => string, n: JudgedNote) =>
    picked.filter((p) => value(p) === value(n)).length;
  const card = (n: JudgedNote) => `${n.run}|${n.entry}`;
  const song = (n: JudgedNote) => `${n.artist}|${n.title}`.toLowerCase();

  for (const { group, classification, take } of mix) {
    const pool = all.filter(
      (n) => verdictGroup(n) === group && (!classification || n.classification === classification)
    );
    for (let i = 0; i < take; i++) {
      // Least-used card first, then run, then prompt. One note per song:
      // two notes on one song would be looked up together.
      const best = pool
        .filter((n) => same(card, n) < MAX_PER_CARD && same(song, n) === 0 && same((p) => p.note, n) === 0)
        .map((n) => ({ n, rank: [same(card, n), same((p) => p.run, n), same((p) => p.prompt, n)], tie: shuffleKey("pick", n) }))
        .sort((a, b) =>
          a.rank[0]! - b.rank[0]! || a.rank[1]! - b.rank[1]! || a.rank[2]! - b.rank[2]! || (a.tie < b.tie ? -1 : 1)
        )[0];
      if (!best) throw new Error(`not enough ${classification ?? group} notes: wanted ${take}, found ${i}`);
      picked.push(best.n);
    }
  }
  return picked.sort((a, b) => (shuffleKey("show", a) < shuffleKey("show", b) ? -1 : 1));
}

function buildSheet(picked: JudgedNote[]): { sheet: NoteSheet; key: SheetKey } {
  const ids = picked.map((_, i) => `n${String(i + 1).padStart(2, "0")}`);
  const items = picked.map((n, i) => ({
    id: ids[i]!,
    artist: n.artist,
    title: n.title,
    note: n.note,
    prompt: n.prompt,
    albumReleaseDateShown: n.albumReleaseDateShown,
  }));
  // Labels carry this id, so they can't be compared against another sheet.
  const id = sha(JSON.stringify(items)).slice(0, 12);
  return {
    sheet: { id, items },
    key: {
      comment: "Don't open this file, or the runs it points to, before every note is labeled. The runs hold the old answers.",
      sheet: id,
      items: picked.map((n, i) => ({ id: ids[i]!, run: n.run, entry: n.entry, index: n.index })),
    },
  };
}

function renderPage(sheet: NoteSheet, template: string): string {
  // "<" is the only way out of a <script> block. The page itself only ever
  // sets textContent. A function, because "$&" in a note is special to replace.
  const data = JSON.stringify(sheet).replaceAll("<", "\\u003c");
  return template.replace("__SHEET__", () => data);
}

// --- the labels -----------------------------------------------------------------

function checkLabels(sheet: NoteSheet, file: any) {
  const labels = new Map<string, { label: Label; comment: string }>();
  const problems: string[] = [];
  const known = new Set(sheet.items.map((i) => i.id));
  const seen = new Set<string>();

  if (!Array.isArray(file?.labels)) {
    problems.push("no list of labels in this file");
  } else {
    if (file.sheet !== sheet.id) problems.push(`these labels are for another sheet (${file.sheet}, not ${sheet.id})`);
    for (const row of file.labels) {
      const id = row?.id;
      if (!known.has(id)) problems.push(`unknown note ${JSON.stringify(id)}`);
      else if (seen.has(id)) problems.push(`${id} is there twice`);
      else if (LABELS.includes(row.label)) labels.set(id, { label: row.label, comment: String(row.comment ?? "") });
      else if (row.label !== null && row.label !== undefined) {
        problems.push(`${id}: ${JSON.stringify(row.label)} is not one of ${LABELS.join(", ")}`);
      }
      seen.add(id);
    }
  }
  const missing = sheet.items.map((i) => i.id).filter((id) => !labels.has(id));
  return { labels, problems, missing };
}

type Disagreement = { item: SheetItem; label: Label; comment: string; verdict: Group; reasoning: string };
type Comparison = {
  total: number;
  table: Record<Label, Record<Label, number>>; // table[the person's label][the judge's]
  missed: number;
  wronglyFlagged: number;
  disagreements: Disagreement[];
};

function compareLabels(sheet: NoteSheet, key: SheetKey, notes: JudgedNote[], file: unknown): Comparison {
  const { labels, problems, missing } = checkLabels(sheet, file);
  if (problems.length) throw new Error(`Can't use these labels:\n  ${problems.join("\n  ")}`);
  if (missing.length) {
    // Nothing more than this: a verdict shown now would spoil the rest.
    throw new Error(`${labels.size} of ${sheet.items.length} labelled. Still to do: ${missing.join(", ")}`);
  }
  if (key.sheet !== sheet.id) throw new Error("note-sheet-key.json is for another sheet");

  const zeros = () => Object.fromEntries(LABELS.map((l) => [l, 0])) as Record<Label, number>;
  const table = Object.fromEntries(LABELS.map((l) => [l, zeros()])) as Comparison["table"];
  const disagreements: Disagreement[] = [];
  for (const item of sheet.items) {
    const at = key.items.find((k) => k.id === item.id);
    const judged = notes.find((n) => n.run === at?.run && n.entry === at.entry && n.index === at.index);
    if (judged?.note !== item.note) throw new Error(`${item.id}: the key doesn't lead to this note`);
    const { label, comment } = labels.get(item.id)!;
    const verdict = verdictGroup(judged);
    table[label][LABEL_FOR[verdict]]++;
    if (label !== LABEL_FOR[verdict]) {
      disagreements.push({ item, label, comment, verdict, reasoning: judged.reasoning });
    }
  }
  const wrong = table.wrong;
  return {
    total: sheet.items.length,
    table,
    missed: wrong.true + wrong["cant-tell"] + wrong["no-fact"],
    wronglyFlagged: table.true.wrong + table["no-fact"].wrong,
    disagreements,
  };
}

function renderComparison(c: Comparison): string {
  const row = (cells: (string | number)[]) => cells.map((x, i) => (i ? String(x).padStart(11) : String(x).padEnd(16))).join("");
  const { wrong } = c.table;
  return [
    `${c.total} of ${c.total} labelled. Counts only: the sample is loaded with suspected bad notes.`,
    "",
    `Bad notes the judge missed: ${c.missed} (you said wrong; it said true ${wrong.true}, unverifiable ${wrong["cant-tell"]}, not checkable ${wrong["no-fact"]})`,
    `Bad notes the judge caught: ${wrong.wrong}`,
    `Good notes it wrongly flagged: ${c.wronglyFlagged} (it said invented; you said true ${c.table.true.wrong}, no fact ${c.table["no-fact"].wrong})`,
    "",
    "Down: your label. Across: the judge's verdict, in the same words.",
    row(["", ...LABELS]),
    ...LABELS.map((label) => row([label, ...LABELS.map((l) => c.table[label][l])])),
    "",
    `Disagreements: ${c.disagreements.length}`,
    ...c.disagreements.flatMap((d) => [
      "",
      `${d.item.id}  ${d.item.artist} — ${d.item.title}`,
      `  note:    ${d.item.note}`,
      `  you:     ${d.label}${d.comment ? ` (${d.comment})` : ""}`,
      `  judge:   ${d.verdict}`,
      `  because: ${d.reasoning}`,
    ]),
  ].join("\n");
}

// --- command line ---------------------------------------------------------------

function main([command, file]: string[]) {
  if (command === "sheet") {
    const { sheet, key } = buildSheet(pickNotes(loadNotes(RUNS_DIR, SOURCE_RUNS), MIX));
    writeJson(PATHS.sheet, sheet);
    writeJson(PATHS.key, key);
    fs.writeFileSync(PATHS.page, renderPage(sheet, fs.readFileSync(PATHS.template, "utf8")));
    console.log(`${sheet.items.length} notes. Open ${PATHS.page}`);
  } else if (command === "compare" && file) {
    const notes = loadNotes(RUNS_DIR, SOURCE_RUNS);
    console.log(renderComparison(compareLabels(readJson(PATHS.sheet), readJson(PATHS.key), notes, readJson(file))));
  } else {
    throw new Error("Usage: note-labels.ts sheet | compare <note-labels.json>");
  }
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}

export {
  LABELS, MIX, PATHS, SOURCE_RUNS,
  buildSheet, checkLabels, compareLabels, loadNotes, pickNotes, renderComparison, renderPage, verdictGroup,
};
export type { Label, LabelFile, NoteSheet };
