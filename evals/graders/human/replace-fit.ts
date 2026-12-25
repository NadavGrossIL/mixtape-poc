// replace-fit: does the new song suit the request and its place on the
// mixtape? A person decides; this makes the reading list and reads it back.
//
// Usage:
//   node evals/graders/human/replace-fit.ts sheet <run dir> [--out <grades dir>]
//   node evals/graders/human/replace-fit.ts read <run dir> [--out <grades dir>]
//
// `sheet` writes <grades>/<run>/replace-fit.md, to fill in, and its key.
// `read` turns the filled-in sheet into <grades>/<run>/replace-fit.json, which
// report.ts shows. The sheet leaves out the case's name, whether it is a trap,
// what it was meant to test and the liner notes: each of them hints at an
// answer. Both quote the run's cards and this repo is public, so a run that is
// not in git needs --out pointing outside the repo.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { RUNS_DIR, readJson, writeJson } from "../../util.ts";
import { delivered, trialOf } from "../judge/ask.ts";
import type { SavedEntry, SavedTrack, Status } from "../types.ts";

const GRADES_DIR = path.join(import.meta.dirname, "..", "..", "grades");
const VERDICTS = ["pass", "fail", "unknown"];

type Place = { item: string; id: string; trial: number; position: number };
type Ref = { id: string; trial: number };
type Key = { comment: string; items: Place[]; noCard: Ref[] };
type Read = {
  eval: "replace-fit";
  run: string;
  grader: "person";
  cards: number;
  noCard: Ref[];
  unread: string[]; // no verdict yet: not the same as "unknown"
  statuses: Record<string, number>;
  results: (Ref & { status: Status; findings: []; comment?: string })[];
};

// One line and no markup, so a request can't add a verdict or a heading.
const plain = (text: unknown) => String(text ?? "").replace(/\s+/g, " ").trim().replace(/[\\`*_[\]<>#]/g, "\\$&");
const song = (t: SavedTrack | undefined) => (t ? `${plain(t.artist)}: ${plain(t.title)}` : null);

function positionOf(entry: SavedEntry): number | null {
  if (!delivered(entry)) return null;
  const position = entry.changed?.[0] ?? entry.case?.position;
  return position !== undefined && entry.before?.tracks[position] && entry.card.tracks[position] ? position : null;
}

function renderItem(item: string, entry: SavedEntry, position: number): string {
  const { tracks } = entry.before!;
  const fits = entry.card!.tracks;
  return [
    `## ${item}`,
    "",
    `- Request: ${plain(entry.prompt ?? entry.case?.prompt ?? entry.before!.prompt) || "(none)"}`,
    `- Mixtape: ${plain(entry.before!.title)}`,
    ...tracks.map((t, i) => `  ${i + 1}. ${song(t)}${i === position ? " (this one was replaced)" : ""}`),
    `- Old song: ${song(tracks[position])}`,
    `- **New song: ${song(fits[position])}**`,
    `- Plays after: ${song(fits[position - 1]) ?? "nothing, it opens the mixtape"}`,
    `- Plays before: ${song(fits[position + 1]) ?? "nothing, it closes the mixtape"}`,
    "",
    "Verdict:",
    "Comment:",
  ].join("\n");
}

const INTRO = `# Does the new song fit?

A listener asked for one song on a mixtape to be replaced. For each, write one
word after "Verdict:".

- pass: it matches the request and sits well between its neighbours
- fail: it breaks the request, or jars with the songs around it
- unknown: you don't know the music well enough, even after listening

Judge the new song, not whether it is better than the old one. Leave a verdict
empty if you haven't decided. A comment is optional, on one line. Don't open
the key or the run before every verdict is in.
`;

function buildSheet(entries: SavedEntry[]): { text: string; key: Key } {
  const replaces = entries.filter((e) => (e.action ?? e.case?.action) === "replace");
  const ref = (e: SavedEntry): Ref => ({ id: e.id, trial: trialOf(e) });
  // mixed, but the same every time
  const order = (e: SavedEntry) => createHash("sha256").update(`${e.id}#${trialOf(e)}`).digest("hex");
  const readable = replaces.filter((e) => positionOf(e) !== null).sort((a, b) => order(a).localeCompare(order(b)));
  const items = readable.map((e, i) => ({ item: `Song ${i + 1}`, ...ref(e), position: positionOf(e)! }));
  return {
    text: [INTRO, ...readable.map((e, i) => renderItem(items[i]!.item, e, items[i]!.position))].join("\n\n") + "\n",
    key: {
      comment: "Don't open this before every verdict is in.",
      items,
      noCard: replaces.filter((e) => positionOf(e) === null).map(ref),
    },
  };
}

function readSheet(run: string, text: string, key: Key): Read {
  const answers = new Map<string, { verdict: string; comment: string }>();
  for (const part of text.split(/^## /m).slice(1)) {
    const item = part.split("\n", 1)[0]!.trim();
    if (answers.has(item)) throw new Error(`${item} is in the sheet twice`);
    const after = (label: string) => part.match(new RegExp(`^${label}:[ \\t]*(.*)$`, "m"))?.[1]?.trim() ?? "";
    answers.set(item, { verdict: after("Verdict").toLowerCase(), comment: after("Comment") });
  }
  const results: Read["results"] = [];
  const unread: string[] = [];
  for (const { item, id, trial } of key.items) {
    const answer = answers.get(item);
    if (!answer) throw new Error(`${item} is missing from the sheet`);
    if (!answer.verdict) {
      unread.push(item);
      continue;
    }
    if (!VERDICTS.includes(answer.verdict)) throw new Error(`${item}: "${answer.verdict}" is not ${VERDICTS.join(", ")}`);
    results.push({ id, trial, status: answer.verdict as Status, findings: [], ...(answer.comment ? { comment: answer.comment } : {}) });
  }
  const statuses: Record<string, number> = {};
  for (const r of results) statuses[r.status] = (statuses[r.status] ?? 0) + 1;
  return { eval: "replace-fit", run, grader: "person", cards: results.length, noCard: key.noCard, unread, statuses, results };
}

function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: "string" } } });
  const [command, dir, extra] = positionals;
  if (!["sheet", "read"].includes(command ?? "") || !dir || extra) {
    throw new Error("Usage: replace-fit.ts sheet|read <run dir> [--out <grades dir>]");
  }
  const runDir = path.resolve(dir);
  const run = path.basename(runDir);
  const out = path.resolve(values.out ?? GRADES_DIR);
  for (const runs of [RUNS_DIR, path.dirname(runDir)]) {
    if (out === runs || out.startsWith(runs + path.sep)) throw new Error(`Refusing to write into a runs folder: ${out}`);
  }
  const file = (name: string) => path.join(out, run, name);
  if (command === "sheet") {
    // someone's reading time is in there
    if (fs.existsSync(file("replace-fit.md"))) throw new Error(`${file("replace-fit.md")} already exists. Move it away to make a new one.`);
    const { text, key } = buildSheet(readJson(path.join(runDir, "cards.json")));
    if (!key.items.length) throw new Error(`No replaced song to read in ${run}`);
    fs.mkdirSync(path.join(out, run), { recursive: true });
    fs.writeFileSync(file("replace-fit.md"), text);
    writeJson(file("replace-fit-key.json"), key);
    console.log(`${key.items.length} songs to read, ${key.noCard.length} never delivered. Fill in ${file("replace-fit.md")}`);
    return;
  }
  const read = readSheet(run, fs.readFileSync(file("replace-fit.md"), "utf8"), readJson(file("replace-fit-key.json")));
  if (!read.cards) throw new Error("NOTHING READ: the sheet has no verdict yet");
  writeJson(file("replace-fit.json"), read);
  console.log(`${read.cards} read, ${read.unread.length} without a verdict -> ${file("replace-fit.json")}`);
}

if (import.meta.main) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}

export { buildSheet, readSheet };
