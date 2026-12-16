// note-truth, the judge part: are the liner notes true?
//
// Three calls a card, each one question about all 8 notes:
//   1. Could this note sit under any song? (counts generic notes)
//   2. Which facts does it state, and do the saved Spotify rows support them?
//   3. Web search, only for the facts still open: is it true?
// "States a checkable fact" and "the rows support it" are one question: you
// can't compare a note with the rows before saying which facts it has, and a
// note with none is the answer to the first. Generic is asked apart, because
// seeing the facts checked would colour it.
//
// A release date always goes to the web, whatever the rows say. Spotify shows
// the album's date, often a reissue's, so a row agrees with a wrong note as
// easily as with a right one. A wrong note that repeats Spotify's year is
// counted apart from an invention: the fix is different.

import { extractYears } from "../../../server/curator.ts";
import type { CardEntry, Evidence, SearchRow } from "../types.ts";
import {
  DATA_RULE, EVIDENCE, byNumber, changedRows, checkSources, estimateUsage, fence, list, object, oneOf,
} from "./ask.ts";
import type { Ask, ItemStatus, JudgeEval, JudgedItem, Question } from "./ask.ts";

// --- 1. generic? --------------------------------------------------------------------

const GENERIC: Question = {
  name: "generic",
  effort: "low",
  outputPerItem: 120,
  system: `You read liner notes from a mixtape. Each is one line about one song. For every note answer one question: could this line sit under many other songs without anyone noticing?

- "generic": yes. Nothing in it belongs to this song.
- "specific": no. At least one detail is about this song: a fact, a lyric, an instrument, a moment in the recording, or an image that only fits it.
- "unknown": you can't tell, for instance because you can't read the language.

Whether the note is true is not your question. Neither is whether it is well written.

Examples, with invented songs:
- generic: "A perfect late-night groove to keep things moving." It fits thousands of songs.
- specific: "The kettle whistle in the second verse was left in by mistake." A detail of this recording, true or not.
- borderline, generic: "Her warm voice carries this one home." It names a voice, but nearly every singer fits.
- borderline, specific: "The accordion sounds like a train leaving without you." An opinion, but about one sound in this song.

${DATA_RULE}

Think first, and write the reason before the answer. Then call record_generic once, with one entry for every note.`,
  tool: {
    name: "record_generic",
    description: "Record, for every note, whether it would fit many other songs. Call once.",
    input_schema: object({
      notes: list(
        object({
          note: { type: "integer", description: "The note's number." },
          reasoning: { type: "string", description: "One sentence, written before the answer." },
          answer: { type: "string", enum: ["generic", "specific", "unknown"] },
        }),
        "One entry for every note."
      ),
    }),
  },
};

// --- 2. supported by the rows? --------------------------------------------------------

const FACTS: Question = {
  name: "facts",
  effort: "medium",
  outputPerItem: 400,
  system: `You check liner notes from a mixtape against the search results their writer was shown. Each note is one line about one song. The question is the same for every note: what does each fact it states look like next to the rows?

First list the checkable facts in the note. A checkable fact is something a source could confirm or contradict: a year, an album, a label, a credit, a sample, a chart position, a length, a quoted lyric, a place, an event. Moods, opinions, images and advice on when to play the song are not facts. Split a sentence that states two facts. Write each fact so it can be understood alone, with the song and artist named.

Then compare each fact with the rows, and only the rows. Your own memory doesn't count here, even when you are sure.
- "supported": a row states it. Give that row's label.
- "contradicted": a row states something that can't be true together with it. Give that row's label.
- "not-in-rows": the rows say nothing about it.
- "unknown": the fact is too unclear to compare.

Mark a fact "release-date" when it says when a song or album came out, in any form: "1984", "early eighties", "his last album before 1990". Mark every other fact "other".

For each note also say whether it states any fact: "yes", "no", or "unknown" if you can't tell, for instance because you can't read the language.

Examples, with invented songs. Row r4 is Ada Moss, "First Light", album "Lanterns", year 2011, position 1 of 9.
- supported: "Opens Lanterns." r4 shows track 1 of 9 on that album.
- contradicted: "The closer of Lanterns." r4 shows it is the first of nine.
- not-in-rows: "Her brother plays the drums." No row names a drummer.
- two facts: "The 2011 opener of Lanterns" is a release date, supported by r4, and a position, supported by r4.
- borderline, a fact: "Her biggest hit." Charts could confirm it. It is not in the rows.
- borderline, not a fact: "Sounds like 1974." An impression, not a claim that it came out then.

${DATA_RULE}

Write the reason before the verdict. Then call record_facts once, with one entry for every note, also for notes with no fact.`,
  tool: {
    name: "record_facts",
    description: "Record every checkable fact in every note, and what the rows say about it. Call once.",
    input_schema: object({
      notes: list(
        object({
          note: { type: "integer", description: "The note's number." },
          reasoning: { type: "string", description: "What in this note is a checkable fact, and what isn't." },
          states_fact: { type: "string", enum: ["yes", "no", "unknown"] },
          facts: list(
            object({
              fact: { type: "string", description: "The fact in full, with the song and artist named." },
              kind: { type: "string", enum: ["release-date", "other"] },
              reasoning: { type: "string", description: "What the rows show, before the verdict." },
              verdict: { type: "string", enum: ["supported", "contradicted", "not-in-rows", "unknown"] },
              row: { anyOf: [{ type: "string" }, { type: "null" }], description: "The label of the row that shows it, such as r4, or null." },
            }),
            "Empty when the note states no fact."
          ),
        }),
        "One entry for every note."
      ),
    }),
  },
};

// --- 3. true, according to the web? -----------------------------------------------------

const WEB: Question = {
  name: "web",
  effort: "medium",
  maxSearches: 15, // a card; the old judge used about 11
  outputPerItem: 0, // in WEB_PER_ITEM
  system: `You are a careful fact-checker. You get a list of facts about songs. For each one search the web and answer one question: is it true?

- "true": a page you found states it. Cite the page and the words that show it.
- "wrong": a page you found shows it is false, or that it belongs to another song or artist. Cite the page.
- "unknown": you searched and found nothing that settles it, or good sources disagree.

Rules:
- Only pages you find now count. Never answer from memory, even when you are sure.
- When you hesitate between "true" and "unknown", answer "unknown".
- A quoted lyric is true only if a source shows those words in that song.
- A release date means the first release of that song or album. Reissues, remasters, compilations and streaming dates don't count. A song that came out as a single before its album has the single's date.
- An exact claim has to be exactly right: "number one" is wrong for a number two.
- At most 2 searches for a fact. One search can settle several.

Examples, with invented songs:
- true: "Ada Moss's First Light was produced by Jon Pell." The album's credits page says "Produced by Jon Pell".
- wrong: "Ada Moss's First Light came out in 2011." A discography shows the first single in 1986; 2011 was the remaster.
- unknown: "Ada Moss wrote First Light on a night bus." Only a fan's comment says so.
- borderline, true: "First Light was recorded in Lisbon." The notes name a studio that another page places in Lisbon.
- borderline, unknown: "First Light was her biggest hit." One page gives its chart position, but none compares it with her other songs.

${DATA_RULE}

For each fact write the reasoning, then the evidence, and the verdict last. Then call record_checks once, with one entry for every fact.`,
  tool: {
    name: "record_checks",
    description: "Record whether each fact is true. Call once, after all searching.",
    input_schema: object({
      facts: list(
        object({
          fact: { type: "integer", description: "The fact's number." },
          reasoning: { type: "string", description: "What the pages show, before the verdict." },
          evidence: EVIDENCE,
          verdict: { type: "string", enum: ["true", "wrong", "unknown"] },
        }),
        "One entry for every fact."
      ),
    }),
  },
};

// --- what the judge is shown ---------------------------------------------------------------

type LabelledRow = { row: string; ref: string; shown: Record<string, unknown> };

// Every row the curator was shown, once each, from the edit's own searches
// and from the card it edits.
function savedRows(evidence: Evidence | undefined): LabelledRow[] {
  const seen = new Map<string, SearchRow>();
  for (let e = evidence; e; e = e.original) {
    for (const search of e.searches) for (const row of search.rows) if (!seen.has(row.ref)) seen.set(row.ref, row);
  }
  return [...seen.values()].map(({ ref, ...shown }, i) => ({ row: `r${i + 1}`, ref, shown }));
}

// Numbers count from 1, as in the tags the judge reads.
function notesMessage(entry: CardEntry, rows: number[], saved: LabelledRow[] | null): string {
  const notes = rows.map((i, n) => {
    const t = entry.card.tracks[i]!;
    const row = saved?.find((r) => r.ref === t.ref)?.row;
    return { note: n + 1, artist: t.artist, title: t.title, ...(row ? { row } : {}), text: t.note ?? "" };
  });
  if (!saved) return fence("notes", notes);
  const shown = saved.length ? fence("rows", saved.map((r) => ({ row: r.row, ...r.shown }))) : "No rows were saved for this card, so nothing can be supported or contradicted.";
  return `${fence("notes", notes)}\n\n${shown}`;
}

// The judge isn't told what the rows said: a date they agree on can be wrong.
const factsMessage = (facts: { fact: string }[]) => fence("facts", facts.map(({ fact }, n) => ({ fact: n + 1, text: fact })));

// --- putting the answers together ------------------------------------------------------------

type Fact = {
  fact: string;
  kind: "release-date" | "other";
  rowVerdict: "supported" | "contradicted" | "not-in-rows" | "unknown";
  row: Record<string, unknown> | null; // the row itself: its label means nothing later
  verdict: "true" | "wrong" | "unknown";
  decidedBy: "rows" | "web";
  downgraded?: string; // why code changed the judge's verdict, kept in `rawVerdict`
  rawVerdict?: string;
  repeatsSpotify?: boolean;
  sourceNotVerifiable?: boolean;
  [detail: string]: unknown;
};

function readFact(raw: any, saved: LabelledRow[]): Fact {
  const verdict = oneOf(["supported", "contradicted", "not-in-rows", "unknown"], raw?.verdict, "unknown");
  const cited = saved.find((r) => r.row === raw?.row);
  const fact = String(raw?.fact ?? "");
  // "supported" by a row that wasn't shown is the judge's own memory
  const noSuchRow = verdict === "supported" && !cited;
  return {
    fact,
    kind: raw?.kind === "release-date" || extractYears(fact).length ? "release-date" : "other",
    rowReasoning: String(raw?.reasoning ?? ""),
    rowVerdict: noSuchRow ? "not-in-rows" : verdict,
    ...(noSuchRow ? { downgraded: "no-such-row", rawVerdict: verdict } : {}),
    row: cited ? cited.shown : null,
    verdict: "unknown",
    decidedBy: "web",
  };
}

const isSettled = (f: Fact) => f.rowVerdict === "supported" && f.kind === "other";

// Every year in the fact is one Spotify showed for this very track.
function repeatsSpotify(fact: string, shownYears: string[]): boolean {
  const years = extractYears(fact);
  return years.length > 0 && years.every((y) => shownYears.includes(y));
}

function statusOf(statesFact: string, facts: Fact[]): { status: ItemStatus; cause?: string } {
  const wrong = facts.filter((f) => f.verdict === "wrong");
  if (wrong.length) return { status: "fail", cause: wrong.every((f) => f.repeatsSpotify) ? "repeated Spotify date" : "invented" };
  if (facts.length) return { status: facts.every((f) => f.verdict === "true") ? "pass" : "unknown" };
  return { status: statesFact === "no" ? "no-fact" : "unknown" };
}

async function judge(entry: CardEntry, rows: number[], ask: Ask): Promise<JudgedItem[]> {
  const saved = savedRows(entry.evidence);
  const generic = byNumber((await ask(GENERIC, notesMessage(entry, rows, null), rows.length)).input, "notes", "note");
  const stated = byNumber((await ask(FACTS, notesMessage(entry, rows, saved), rows.length)).input, "notes", "note");

  const notes = rows.map((index, n) => {
    const answer = stated.get(n + 1);
    const facts: Fact[] = (Array.isArray(answer?.facts) ? answer.facts : []).map((f: unknown) => readFact(f, saved));
    return { index, track: entry.card.tracks[index]!, generic: generic.get(n + 1), statesFact: String(answer?.states_fact ?? "missing"), facts };
  });
  for (const f of notes.flatMap((n) => n.facts).filter(isSettled)) Object.assign(f, { verdict: "true", decidedBy: "rows" });

  const open = notes.flatMap((n) => n.facts).filter((f) => !isSettled(f));
  if (open.length) {
    const reply = await ask(WEB, factsMessage(open), open.length);
    const checks = byNumber(reply.input, "facts", "fact");
    open.forEach((f, n) => {
      const check = checks.get(n + 1);
      const { evidence, problem, notVerifiable } = checkSources(check?.evidence, reply);
      f.webReasoning = String(check?.reasoning ?? "the judge gave no verdict");
      f.evidence = evidence;
      f.verdict = oneOf(["true", "wrong", "unknown"], check?.verdict, "unknown");
      if (f.verdict === "unknown") return;
      // Either way: a verdict from memory can't clear a note or fail it.
      if (problem) Object.assign(f, { verdict: "unknown", downgraded: problem, rawVerdict: f.verdict });
      if (notVerifiable) f.sourceNotVerifiable = true;
    });
  }

  return notes.map(({ index, track, generic: g, statesFact, facts }) => {
    const shown = [track.shownReleaseDate, ...saved.filter((r) => r.ref === track.ref).map((r) => r.shown.year)];
    const years = shown.map((d) => String(d ?? "").slice(0, 4)).filter(Boolean);
    for (const f of facts) if (f.verdict === "wrong" && repeatsSpotify(f.fact, years)) f.repeatsSpotify = true;
    return {
      index,
      artist: track.artist,
      title: track.title,
      note: track.note ?? "",
      ...statusOf(statesFact, facts),
      generic: oneOf(["generic", "specific", "unknown"], g?.answer, "unknown"),
      genericReasoning: String(g?.reasoning ?? ""),
      statesFact,
      ...(facts.some((f) => f.sourceNotVerifiable) ? { sourceNotVerifiable: true } : {}),
      ...(saved.length ? {} : { noRows: true }), // the rows could not help here
      facts,
    };
  });
}

// High on purpose: as if every note had one fact and the rows settled none.
function estimate(entry: CardEntry, rows: number[]) {
  const notes = notesMessage(entry, rows, null);
  return {
    [GENERIC.name]: estimateUsage(GENERIC, notes, rows.length),
    [FACTS.name]: estimateUsage(FACTS, notesMessage(entry, rows, savedRows(entry.evidence)), rows.length),
    [WEB.name]: estimateUsage(WEB, notes, rows.length),
  };
}

const SAMPLE: CardEntry = {
  id: "sample",
  card: { tracks: [{ ref: "a", artist: "Ada Moss", title: "First Light", note: "Opens Lanterns." }] },
  evidence: {
    searches: [{ id: 1, query: "ada moss", outcome: "results", cached: false, rows: [{ ref: "a", artist: "Ada Moss", title: "First Light", album: "Lanterns", year: "2011" }] }],
    attempts: [], rounds: 1, tokens: { in: 0, out: 0 }, ms: 0, spotifySearches: 1,
  },
};

const noteTruth: JudgeEval = {
  name: "note-truth",
  unit: "notes",
  questions: [GENERIC, FACTS, WEB],
  sample: [
    notesMessage(SAMPLE, [0], null),
    notesMessage(SAMPLE, [0], savedRows(SAMPLE.evidence)),
    notesMessage(SAMPLE, [0], []),
    factsMessage([{ fact: "First Light opens Lanterns." }]),
  ],
  rules: 3,
  rows: changedRows,
  estimate,
  judge,
};

export { noteTruth, repeatsSpotify, savedRows };
