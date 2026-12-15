// note-truth, the code half: years in a note against the date Spotify showed.

import test from "node:test";
import assert from "node:assert";
import path from "node:path";
import { groundInvented, groundNote, noteTruthCode } from "../graders/code/note-truth.ts";
import { readJson } from "../util.ts";

const fixture = () => readJson(path.join(import.meta.dirname, "..", "fixtures", "note-truth.json"));
const status = (note: string, shown: unknown, names?: string[]) => groundNote(note, shown, names).status;

test("each way a year can relate to the shown date", () => {
  assert.strictEqual(status("all whip-crack funk guitar", "1980-01-01"), "no-year-in-note");
  assert.deepStrictEqual(groundNote("this 1992 late-night ballad", "1992-05-01"), {
    status: "grounded",
    noteYears: ["1992"],
    shownYear: "1992",
  });
  // the server lets a year be off by one; that stays visible as its own status
  assert.strictEqual(status("a 2008 anthem", "2007-10-09"), "within-tolerance");
  assert.strictEqual(status("a 1955 postcard", "1964-01-01"), "mismatch");
  assert.strictEqual(status("a 2009 anthem", "2007-10-09"), "mismatch", "off by two is already too far");
  assert.strictEqual(status("cut 1970, reissued 1999", "1970-11-01"), "partial");
});

test("no shown date is unknown, never grounded", () => {
  assert.strictEqual(status("a 1999 peak", null), "unknown");
  assert.strictEqual(status("a 1999 peak", "n/a"), "unknown");
});

test("a year in the song's or album's name is a name, as on the server", () => {
  assert.strictEqual(status("1979 bottles boredom", "1995", ["1979"]), "no-year-in-note");
  assert.strictEqual(status("1979, from 1995", "1995", ["1979"]), "grounded");
  assert.deepStrictEqual(noteTruthCode.grade(fixture().names)!.findings, []);
});

test("without saved searches an album's name can't be known, so it is flagged for a person", () => {
  const { names } = fixture();
  delete names.evidence;
  const got = noteTruthCode.grade(names)!;
  assert.strictEqual(got.status, "flagged");
  assert.deepStrictEqual(got.findings.map((f) => f.track), [2]);
});

test("a continued edit finds the album in the original card's searches", () => {
  const { names } = fixture();
  names.evidence = { ...names.evidence, searches: [], original: names.evidence };
  assert.strictEqual(noteTruthCode.grade(names)!.status, "clear");
});

test("good card is clear, and clear is not called a pass", () => {
  const got = noteTruthCode.grade(fixture().good)!;
  assert.strictEqual(got.status, "clear");
  assert.deepStrictEqual(got.findings, []);
  assert.deepStrictEqual(got.facts, { notes: 3, byStatus: { grounded: 1, "within-tolerance": 1, "no-year-in-note": 1 } });
});

test("bad card is flagged; a flag outranks an unknown on the same card", () => {
  const { bad } = fixture();
  const got = noteTruthCode.grade(bad)!;
  assert.strictEqual(got.status, "flagged");
  assert.deepStrictEqual(
    got.findings.map(({ kind, track, detail }) => ({ kind, track, detail })),
    [
      { kind: "mismatch", track: 1, detail: "note says 1955, Spotify showed 1964" },
      { kind: "partial", track: 2, detail: "note says 1970 and 1999, Spotify showed 1970" },
      { kind: "unknown", track: 3, detail: "note says 2011, no Spotify date saved" },
    ]
  );
  assert.strictEqual(got.findings[0]!.text, bad.card.tracks[0].note);
});

test("a year with no date to check it against is unknown, and so is an empty card", () => {
  const { unknown } = fixture();
  assert.strictEqual(noteTruthCode.grade(unknown)!.status, "unknown");
  assert.strictEqual(noteTruthCode.grade({ ...unknown, card: { tracks: [] } })!.status, "unknown");
});

// Repeating Spotify's wrong date is not inventing: the fix is different.
test("invented notes are split by whether Spotify showed that year", () => {
  const { good, bad } = fixture();
  const judged = [
    { id: "good", track: 1, verdict: "invented" },
    { id: "good", track: 3, verdict: "invented" },
    { id: "bad", track: 1, verdict: "invented" },
    { id: "bad", track: 2, verdict: "true" },
  ];
  const got = groundInvented(judged, [good, bad]);
  assert.deepStrictEqual(got.counts, { grounded: 1, "no-year-in-note": 1, mismatch: 1 });
  assert.deepStrictEqual(got.rows.map((r) => [r.id, r.track]), [["good", 1], ["good", 3], ["bad", 1]], "only invented notes");
});

test("trials are kept apart, and a verdict with no note behind it is shown", () => {
  const { good, bad } = fixture();
  const entries = [{ ...good, id: "x", trial: 1 }, { ...bad, id: "x", trial: 2 }, { id: "lost", error: "terminated" }];
  const got = groundInvented(
    [
      { id: "x", track: 1, verdict: "invented" }, // no trial means the first
      { id: "x", trial: 2, track: 1, verdict: "invented" },
      { id: "x", trial: 2, track: 9, verdict: "invented" },
      { id: "lost", track: 1, verdict: "invented" },
    ],
    entries
  );
  assert.deepStrictEqual(got.rows.map((r) => r.status), ["grounded", "mismatch", "note-not-found", "note-not-found"]);
});
