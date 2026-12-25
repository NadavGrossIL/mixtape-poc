// edits: what had to change changed, and nothing else did, on known edits.

import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { changedRows, edits } from "../graders/code/edits.ts";
import { readJson } from "../util.ts";

const data = () => readJson(path.join(import.meta.dirname, "..", "fixtures", "edits.json"));
// the fixture holds only what each edit writes over the shared card
function edit(name: string, change: (entry: any) => void = () => {}): any {
  const { before, [name]: saved } = data();
  const { put, title, ...entry } = saved;
  const card = structuredClone(before);
  for (const [row, track] of Object.entries(put)) card.tracks[Number(row)] = track;
  if (title) card.title = title;
  const full = { ...entry, before, card };
  change(full);
  return full;
}
const grade = (entry: any) => edits.grade(entry)!;
const kinds = (entry: any) => grade(entry).findings.map((f) => `${f.kind} ${f.track ?? "-"}`);

test("the good refine passes, and the facts say what changed", () => {
  assert.deepEqual(grade(edit("goodRefine")), {
    status: "pass",
    findings: [],
    facts: { changedTracks: [1], kept: 3, titleChanged: false, vibeChanged: false },
  });
});

test("the bad refine fails on every broken promise", () => {
  const got = grade(edit("badRefine"));
  assert.equal(got.status, "fail");
  assert.deepEqual(got.findings.map(({ kind, track }) => `${kind} ${track ?? "-"}`), [
    "not-removed 4",
    "kept-note 2",
    "kept-song 3",
    "kept-song 4",
    "banned-artist 1",
    "banned-artist 4",
    "title -",
  ]);
  assert.deepEqual(got.facts, { changedTracks: [1, 2, 3, 4], kept: 0, titleChanged: true, vibeChanged: false });
});

test("the good replace passes; the bad one touched another row and repeats a song", () => {
  assert.equal(grade(edit("goodReplace")).status, "pass");
  assert.equal(grade(edit("badReplace")).status, "fail");
  assert.deepEqual(kinds(edit("badReplace")), ["kept-song 1", "repeat 4"]);
});

test("a replace that brings the old song back, even as a remaster, fails", () => {
  const back = (track: any) => kinds(edit("goodReplace", (e) => (e.card.tracks[3] = track)));
  assert.deepEqual(back({ artist: "M83", title: "Midnight City", note: "New words." }), ["not-removed 4"]);
  assert.deepEqual(back({ artist: "M83", title: "Midnight City - Remastered", note: "x" }), ["not-removed 4"]);
  assert.deepEqual(back({ artist: "Eric Prydz", title: "Midnight City", note: "a cover" }), []);
  assert.deepEqual(
    back({ artist: "Someone", title: "Else", note: "x", matchedName: "Khruangbin — White Gloves" }),
    ["repeat 4"],
    "what Spotify matched is what plays"
  );
});

test("a replace may not touch the title or the vibe", () => {
  assert.deepEqual(kinds(edit("goodReplace", (e) => (e.card.vibe = "New."))), ["vibe -"]);
});

test("a replace without a usable position is unknown", () => {
  for (const position of [undefined, 9]) {
    assert.equal(grade(edit("goodReplace", (e) => (e.case.position = position))).status, "unknown");
  }
});

test("`keep` narrows what must stay; the note counts as part of the row", () => {
  const loose = (keep: number[]) => edit("goodRefine", (e) => {
    e.case.expect = { keep };
    e.card.tracks[1].note = "Reworded.";
  });
  assert.equal(grade(loose([2, 3])).status, "pass");
  assert.deepEqual(kinds(loose([1, 2])), ["kept-note 2"]);
});

test("a question for a person is flagged, unless code already found a fault", () => {
  const ask = (e: any) => (e.case.expect.person = "Is it calmer?");
  const got = grade(edit("goodRefine", ask));
  assert.equal(got.status, "flagged");
  assert.equal(got.findings[0]!.kind, "person");
  assert.equal(got.findings[0]!.detail, "Is it calmer?");
  assert.match(got.findings[0]!.text, /no Tame Impala.*Beach House — Myth/);
  assert.equal(grade(edit("badRefine", ask)).status, "fail");
});

test("an edit that changed nothing fails, unless nothing was what it had to change", () => {
  const same = (expect: any) => edit("goodRefine", (e) => {
    e.case.expect = expect;
    e.card = structuredClone(e.before);
  });
  assert.deepEqual(kinds(same({ keep: [], person: "More upbeat?" })), ["nothing-changed -"]);
  assert.deepEqual(kinds(same({ remove: [0] })), ["not-removed 1"], "one fault, said once");
  assert.equal(grade(same({ sameTitle: true })).status, "pass");
});

test("a title-only edit is a change", () => {
  const renamed = edit("goodRefine", (e) => {
    e.case.expect = { person: "Is it funnier?" };
    e.card = { ...structuredClone(e.before), title: "New Name" };
  });
  assert.equal(grade(renamed).status, "flagged");
});

test("a lost or an extra row fails", () => {
  assert.deepEqual(kinds(edit("goodRefine", (e) => e.card.tracks.pop())), ["count -", "kept-song 4"]);
  assert.deepEqual(kinds(edit("goodRefine", (e) => e.card.tracks.push({ artist: "A", title: "B", note: "C" }))), ["count -"]);
});

test("missing data is unknown, never a pass", () => {
  assert.equal(grade(edit("goodRefine", (e) => delete e.before)).status, "unknown");
  assert.equal(grade(edit("goodRefine", (e) => delete e.case)).status, "unknown");
  assert.equal(grade(edit("goodRefine", (e) => delete e.case.expect)).status, "unknown");
  assert.equal(grade(edit("goodRefine", (e) => (e.case.expect.remove = [9]))).status, "unknown");
  assert.equal(grade(edit("goodRefine", (e) => (e.case.expect.keep = [9]))).status, "unknown");
  assert.equal(grade(edit("goodRefine", (e) => (e.card.tracks = []))).status, "fail");
});

test("a new card is not an edit", () => {
  assert.equal(edits.grade(edit("goodRefine", (e) => (e.action = "new"))), null);
  assert.equal(edits.grade({ id: "old", card: { tracks: [] } }), null);
});

test("the rows the run saved as changed are compared with the cards", () => {
  assert.equal(grade(edit("goodRefine", (e) => (e.changed = [0]))).facts!.savedChangedTracks, undefined);
  assert.deepEqual(grade(edit("goodRefine", (e) => (e.changed = [0, 2]))).facts!.savedChangedTracks, [1, 3]);
});

test("case and outer spaces are not a change", () => {
  const { before } = data();
  const card = structuredClone(before);
  card.tracks[0].artist = " tame impala ";
  assert.deepEqual(changedRows(before, card), []);
});

test("one record under two names is the same song, by ref or by Spotify link", () => {
  for (const id of [{ ref: "same" }, { spotifyUri: "spotify:track:same" }]) {
    const swap = (row: number) => edit("goodReplace", (e) => {
      Object.assign(e.before.tracks[row], id);
      if (row !== 3) Object.assign(e.card.tracks[row], id);
      e.card.tracks[3] = { artist: "Another Name", title: "Another Title", note: "x", ...id };
    });
    assert.deepEqual(kinds(swap(3)), ["not-removed 4"], JSON.stringify(id));
    assert.deepEqual(kinds(swap(1)), ["repeat 4"], JSON.stringify(id));
  }
});

test("no ref on either song does not make them one", () => {
  const entry = edit("goodReplace", (e) => {
    for (const t of [...e.before.tracks, ...e.card.tracks]) t.ref = "none";
  });
  assert.equal(grade(entry).status, "pass");
});

test("a ruled-out artist is caught as a guest too", () => {
  for (const song of [
    { artist: "Beach House, Tame Impala", title: "Myth", note: "x" },
    { artist: "Beach House", title: "Myth (feat. Tame Impala)", note: "x" },
  ]) {
    assert.deepEqual(kinds(edit("goodRefine", (e) => (e.card.tracks[0] = song))), ["banned-artist 1"]);
  }
});
