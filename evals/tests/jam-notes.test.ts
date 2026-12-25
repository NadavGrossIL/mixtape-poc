// jam-notes: flags the words JAM_RULES bans. A flag is a question for a
// person, so an innocent use being flagged is correct behaviour here.

import test from "node:test";
import assert from "node:assert";
import path from "node:path";
import { flagNote, jamNotes } from "../graders/code/jam-notes.ts";
import { readJson } from "../util.ts";
import { JAM_RULES } from "../../server/curator.ts";

const fixture = () => readJson(path.join(import.meta.dirname, "..", "fixtures", "jam-notes.json"));
const kinds = (note: string) => flagNote(note).map((f) => f.kind);

test("the good jam card is clear", () => {
  assert.deepStrictEqual(jamNotes.grade(fixture().good), { status: "clear", findings: [] });
});

test("the bad jam card is flagged on every note, each for its own reason", () => {
  const got = jamNotes.grade(fixture().bad)!;
  assert.strictEqual(got.status, "flagged");
  assert.deepStrictEqual(
    got.findings.map((f) => [f.track, f.kind, f.detail]),
    [
      [1, "chord", "chords"],
      [2, "key", "key"],
      [3, "capo", "capo"],
      [4, "tuning", "drop D"],
      [5, "tempo", "BPM"],
      [6, "difficulty", "easy"],
      [7, "difficulty", "beginner"],
      [8, "chord", "Am"],
      [8, "chord", "G7"],
    ]
  );
});

test("innocent uses are flagged for a person, never failed", () => {
  const got = jamNotes.grade(fixture().innocent)!;
  assert.strictEqual(got.status, "flagged");
  assert.deepStrictEqual(got.findings.map((f) => [f.track, f.detail]), [[1, "Keys"], [2, "easy"]]);
});

test("the banned things are caught in the shapes a note would use", () => {
  for (const [note, kind] of [
    ["A two-chord groove", "chord"],
    ["Hang on the F# and wait", "chord"],
    ["Bbmaj7 melts into the bridge", "chord"],
    ["Loops G, C and D all night", "chord"],
    ["Stays in E minor throughout", "key"],
    ["Everyone sings it in G", "key"],
    ["The last chorus jumps a key", "key"],
    ["Try it in B-flat", "key"],
    ["Try it in B flat and hold on", "key"],
    ["Try it in A flat", "key"],
    ["A-flat is where it lives", "key"],
    ["The bridge climbs to C sharp", "key"],
    ["Sing it in A, then again", "key"],
    ["Sing it in A and hold on", "key"],
    ["In G, all together", "key"],
    ["Guitars capoed high", "capo"],
    ["Capoing up saves the singer", "capo"],
    ["Tune down a half-step first", "tuning"],
    ["Standard tuning does the job", "tuning"],
    ["Open G makes it ring", "tuning"],
    ["A mid-tempo sway", "tempo"],
    ["Uptempo from the first bar", "tempo"],
    ["120 beats per minute, all heart", "tempo"],
    ["The easiest singalong here", "difficulty"],
    ["Intermediate players can stretch", "difficulty"],
    ["Low difficulty, high reward", "difficulty"],
  ] as const) {
    assert.ok(kinds(note).includes(kind), `${note} → ${kinds(note)}`);
  }
});

test("ordinary words that only look musical are left alone", () => {
  for (const note of [
    "A gentle start, and a tune everyone hums",
    "The B-side that beat the A-side",
    "Keyboard player takes a bow",
    "Monkeys on the cover, an uneasy smile",
    "Accord, record, concord",
    "I am what I am",
    "Lost in A crowd of voices",
    "A flat joke, a sharp answer",
    "A sharp left after the chorus",
    "Capoeira in the kitchen",
    "",
  ]) {
    assert.deepStrictEqual(flagNote(note), [], note);
  }
});

test("a flat or a sharp stays in what the reader is shown, and is said once", () => {
  const details = (note: string) => flagNote(note).map((f) => f.detail);
  assert.deepStrictEqual(details("B-flat major, all night"), ["B-flat major"]);
  assert.deepStrictEqual(details("C sharp minor, all night"), ["C sharp minor"]);
  assert.deepStrictEqual(details("Try it in B-flat"), ["B-flat"]);
  assert.deepStrictEqual(details("Try it in A flat"), ["A flat"]);
});

test("only jam cards are graded, and only their notes", () => {
  const { bad, good } = fixture();
  assert.strictEqual(jamNotes.grade({ ...bad, mode: undefined }), null, "a mixtape note may say anything");
  assert.strictEqual(jamNotes.grade({ ...good, card: { ...good.card, title: "Keys And Chords" } })!.status, "clear");
});

// The word list is ours; the ban is the curator's. If someone edits the ban,
// this fails until a person has compared the two again.
test("the banned list is still the one this grader was written from", () => {
  for (const line of [
    'A note never names a chord, a key, a capo position, a tuning, a tempo, a difficulty grade or a chord count, and never calls a song "easy" or "three chords".',
    'Keep the words "chord" and "capo" out of notes entirely',
  ]) {
    assert.ok(JAM_RULES.includes(line), "JAM_RULES changed: recheck graders/code/jam-notes.ts against it");
  }
});
