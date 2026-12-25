// request-fit: does each track suit the request?
//
// No web and no liner notes: the judge goes by what it knows of the music, and
// a note arguing for its song would sway it. "unknown" is for songs it doesn't
// know. Replaces are left out; a person reads those (human/replace-fit.ts).

import type { CardEntry } from "../types.ts";
import { DATA_RULE, byNumber, changedRows, estimateUsage, fence, list, object, oneOf } from "./ask.ts";
import type { Ask, ItemStatus, JudgeEval, JudgedItem, Question } from "./ask.ts";

const FIT: Question = {
  name: "fit",
  effort: "medium",
  outputPerItem: 350,
  system: `You judge the songs on a mixtape that was made for someone's request. For every track answer one question: would the person who typed this request accept this song as an answer to it?

- "fits": yes. It meets what they asked for: the mood, the occasion, the genre, the era, the language, the artists named or ruled out.
- "doesnt-fit": no. It breaks something they asked for, or it is so far from the mood or occasion that they would skip it.
- "unknown": you don't know this recording well enough to say. Use it freely. Never guess from the title or the artist's name.

The request may come with a later change the listener asked for. Where the two disagree, the change wins. Parts of a request that are about the whole mixtape, such as the order, are not your question.

Judge the song, not your taste. A famous, obvious choice fits as well as a rare one. Being a surprising choice isn't a fault if it still does the job. Judge each track alone, not against the others.

When a request is vague, accept a wide range. When it contradicts itself, a track that meets either side fits.

Examples, with invented songs:
- fits: for "slow songs to cook to", "Copper Pans" by Ada Moss, a quiet mid-tempo ballad.
- doesnt-fit: for "slow songs to cook to", "Riot Shift" by The Hollow Pines, two minutes of fast hardcore punk.
- doesnt-fit: for "Italian pop, nothing in English", a song by an Italian singer that is sung in English. The artist fits; the one thing they ruled out is there.
- borderline, fits: for "rainy Sunday", an upbeat song about the rain. The mood is brighter than expected, but most people would keep it.
- borderline, doesnt-fit: for "songs to help my baby sleep", a gentle song that ends in a loud guitar solo. It starts right and then breaks the purpose.
- unknown: a song by a small artist whose sound you can't recall, even though the title suits the request.

${DATA_RULE}

Write the reason before the verdict: what the request asks of a track, then how this recording sounds. Then call record_fits once, with one entry for every track.`,
  tool: {
    name: "record_fits",
    description: "Record whether each track suits the request. Call once.",
    input_schema: object({
      tracks: list(
        object({
          track: { type: "integer", description: "The track's number." },
          reasoning: { type: "string", description: "One or two sentences, written before the verdict." },
          verdict: { type: "string", enum: ["fits", "doesnt-fit", "unknown"] },
        }),
        "One entry for every track."
      ),
    }),
  },
};

const STATUS: Record<string, ItemStatus> = { fits: "pass", "doesnt-fit": "fail", unknown: "unknown" };

// What the listener chose and typed, and nothing else: the case's `must`, trap
// and era would tell the judge the answer.
function requestOf(entry: CardEntry) {
  return {
    request: entry.prompt ?? entry.case?.prompt ?? entry.card.prompt ?? "",
    ...(entry.case?.adjustment ? { later_change: entry.case.adjustment } : {}),
    ...((entry.mode ?? entry.card.mode) === "jam" ? { occasion: "a jam session: people play these songs together" } : {}),
  };
}

function fitMessage(entry: CardEntry, rows: number[]): string {
  const tracks = rows.map((i, n) => ({ track: n + 1, artist: entry.card.tracks[i]!.artist, title: entry.card.tracks[i]!.title }));
  return `${fence("listener", requestOf(entry))}\n\n${fence("tracks", tracks)}`;
}

async function judge(entry: CardEntry, rows: number[], ask: Ask): Promise<JudgedItem[]> {
  const answers = byNumber((await ask(FIT, fitMessage(entry, rows), rows.length)).input, "tracks", "track");
  return rows.map((index, n) => {
    const { artist, title } = entry.card.tracks[index]!;
    const answer = answers.get(n + 1);
    return {
      index, artist, title,
      status: STATUS[oneOf(["fits", "doesnt-fit", "unknown"], answer?.verdict, "unknown")]!,
      reasoning: String(answer?.reasoning ?? "the judge gave no verdict"),
    };
  });
}

const SAMPLE: CardEntry = {
  id: "sample",
  prompt: "slow songs to cook to",
  mode: "jam",
  case: { id: "sample", category: "sample", prompt: "slow songs to cook to", must: "", adjustment: "warmer" },
  card: { tracks: [{ artist: "Ada Moss", title: "Copper Pans" }] },
};

const requestFit: JudgeEval = {
  name: "request-fit",
  unit: "tracks",
  questions: [FIT],
  sample: [fitMessage(SAMPLE, [0])],
  rules: 1,
  rows: (entry) => (entry.action === "replace" || !requestOf(entry).request ? null : changedRows(entry)),
  estimate: (entry, rows) => ({ [FIT.name]: estimateUsage(FIT, fitMessage(entry, rows), rows.length) }),
  judge,
};

export { fitMessage, requestFit };
