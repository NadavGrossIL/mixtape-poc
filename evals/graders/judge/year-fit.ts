// year-fit, the checker part: when did the tracks first come out that code
// could not settle?
//
// The judge only finds the year. It isn't told which era was asked for, so it
// can't lean towards it, and code does the comparing. Its answers land in
// grades/<run>/inputs/year-fit-checks.json, where the code grader
// (graders/code/year-fit.ts) reads them: run grade.ts again for the score.

import fs from "node:fs";
import path from "node:path";
import { readJson, writeJson } from "../../util.ts";
import { eraOf, inRange, titleToDate, trackKey, yearFit as codeGrader } from "../code/year-fit.ts";
import type { Check, Checks } from "../code/year-fit.ts";
import type { CardEntry } from "../types.ts";
import { DATA_RULE, EVIDENCE, byNumber, checkSources, estimateUsage, fence, list, object } from "./ask.ts";
import type { Ask, ItemStatus, JudgeEval, JudgedItem, Question } from "./ask.ts";

const YEAR: Question = {
  name: "year",
  effort: "medium",
  maxSearches: 15,
  outputPerItem: 0, // in WEB_PER_ITEM
  system: `You find out when songs first came out. For every track search the web and answer one question: in which year was this song by this artist first released?

- The first release counts, in any form: a single, an album, a soundtrack. Reissues, remasters, compilations and streaming dates don't.
- A single that came out the year before its album has the single's year.
- A remaster or a radio edit has the year of the original. A live version, a re-recording or a remix that the title names has its own year. A cover has the year of the cover.
- Give null when you searched and no page settles the year, or good sources disagree. Never answer from memory, even when you are sure, and never guess.
- At most 2 searches a track. One search can settle several. Cite the page and the words that show the year.

Examples, with invented songs:
- a clear year: "First Light - 2011 Remaster" by Ada Moss. A discography lists the single in 1986. Answer 1986.
- a clear year: "Copper Pans" by Ada Moss is on a 2025 album. A music site reports the single's release in October 2024. Answer 2024.
- null: "Riot Shift" by The Hollow Pines. The only page found is a shop that sells a compilation from 2009.
- borderline, a year: one page says "late 1986", another "December 1986". Answer 1986.
- borderline, null: an encyclopedia says 1979, the label's own page says 1980, and nothing explains it.

${DATA_RULE}

For each track write the reasoning, then the evidence, and the year last. Then call record_years once, with one entry for every track.`,
  tool: {
    name: "record_years",
    description: "Record the year each track was first released. Call once, after all searching.",
    input_schema: object({
      tracks: list(
        object({
          track: { type: "integer", description: "The track's number." },
          reasoning: { type: "string", description: "What the pages show, before the year." },
          evidence: EVIDENCE,
          year: { anyOf: [{ type: "integer" }, { type: "null" }] },
        }),
        "One entry for every track."
      ),
    }),
  },
};

const trackMessage = (entry: CardEntry, rows: number[]) =>
  fence("tracks", rows.map((i, n) => ({ track: n + 1, artist: entry.card.tracks[i]!.artist, title: titleToDate(entry.card.tracks[i]!) })));

const inputFile = (grades: string, name: string) => path.join(grades, "inputs", `year-fit-${name}.json`);

// Only a judge's own answers may be asked again or replaced: each judging is
// a fresh one. Any other answer may be a person's.
const BY_JUDGE = "judge ";
const readChecks = (grades: string): Checks => (fs.existsSync(inputFile(grades, "checks")) ? readJson(inputFile(grades, "checks")) : {});
const notByJudge = (checks: Checks): Checks => Object.fromEntries(Object.entries(checks).filter(([, c]) => !c.by.startsWith(BY_JUDGE)));

// The tracks that neither code nor anyone but a judge has settled.
function openRows(entry: CardEntry, grades: string): number[] | null {
  if (!eraOf(entry)) return null;
  const lookups = inputFile(grades, "lookups");
  if (!fs.existsSync(lookups)) {
    throw new Error(`No ${lookups}. Run graders/code/year-fit-lookup.ts first: it is free, and settles most tracks.`);
  }
  const inputs = { "year-fit-lookups": readJson(lookups), "year-fit-checks": notByJudge(readChecks(grades)) };
  const open = codeGrader.grade(entry, inputs)!.findings.filter((f) => f.kind === "unsettled").map((f) => f.track! - 1);
  return open.length ? open : null;
}

const VERDICT: Record<string, Check["verdict"]> = { pass: "fit", fail: "miss" };

async function judge(entry: CardEntry, rows: number[], ask: Ask): Promise<JudgedItem[]> {
  const era = eraOf(entry)!;
  const reply = await ask(YEAR, trackMessage(entry, rows), rows.length);
  const answers = byNumber(reply.input, "tracks", "track");
  return rows.map((index, n) => {
    const track = entry.card.tracks[index]!;
    const { artist } = track;
    const title = titleToDate(track);
    const answer = answers.get(n + 1);
    const { evidence, problem, notVerifiable } = checkSources(answer?.evidence, reply);
    const year: number | null = Number.isInteger(answer?.year) ? answer.year : null;
    // Either way: a year from memory can't clear a track or fail it.
    const why = year === null ? null : problem;
    const fits = why ? null : inRange(year, era);
    const status: ItemStatus = fits === null ? "unknown" : fits ? "pass" : "fail";
    return {
      index, artist, title, status,
      year: why ? null : year,
      ...(why ? { downgraded: why, rawYear: year } : {}),
      ...(year !== null && notVerifiable ? { sourceNotVerifiable: true } : {}),
      reasoning: String(answer?.reasoning ?? "the judge gave no year"),
      evidence,
    };
  });
}

// A page the search returned, if there is one: the others may be from memory.
function sourceOf(item: JudgedItem): string | null {
  const evidence = item.evidence as { url: string; notReturned?: true }[];
  return (evidence.find((e) => !e.notReturned) ?? evidence[0])?.url ?? null;
}

// In the form graders/code/year-fit.ts reads: keyed by its own trackKey.
function toChecks(card: { id: string; trial: number; items: JudgedItem[] }, by: string): Checks {
  return Object.fromEntries(
    card.items.map((item) => [
      trackKey(card, item.index + 1),
      {
        // the code grader ignores a check on another song than the one it asks about
        artist: item.artist,
        title: item.title,
        verdict: VERDICT[item.status] ?? "unsure",
        fact: item.year ? `first released in ${item.year}` : null,
        source: sourceOf(item),
        by,
      },
    ])
  );
}

function pass(card: { id: string; trial: number; items: JudgedItem[] }, grades: string, by: string) {
  const before = readChecks(grades);
  fs.mkdirSync(path.join(grades, "inputs"), { recursive: true });
  writeJson(inputFile(grades, "checks"), { ...before, ...toChecks(card, BY_JUDGE + by), ...notByJudge(before) });
}

const SAMPLE: CardEntry = {
  id: "sample",
  card: {
    tracks: [
      { artist: "Ada Moss", title: "First Light" },
      { artist: "Ada Moss", title: "First Light", matchedName: "Ada Moss — First Light (Ada's Version)" },
    ],
  },
};

const yearFit: JudgeEval = {
  name: "year-fit",
  unit: "tracks",
  questions: [YEAR],
  sample: [trackMessage(SAMPLE, [0, 1])],
  rules: 2,
  rows: openRows,
  estimate: (entry, rows) => ({ [YEAR.name]: estimateUsage(YEAR, trackMessage(entry, rows), rows.length) }),
  judge,
  pass,
};

export { toChecks, yearFit };
