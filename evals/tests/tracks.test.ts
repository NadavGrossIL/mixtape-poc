// tracks: from a search the run saw, and found on Spotify, on known cards.

import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { REQUEST_SEARCH_BUDGET } from "../../server/sharedRun.ts";
import { tracks } from "../graders/code/tracks.ts";
import { readJson } from "../util.ts";

const fixture = () => readJson(path.join(import.meta.dirname, "..", "fixtures", "tracks.json"));
const grade = (entry: any) => tracks.grade(entry)!;
const kinds = (entry: any) => grade(entry).findings.map((f) => `${f.kind} ${f.track}`);

test("the good card passes, with both halves counted", () => {
  const got = grade(fixture().good);
  assert.equal(got.status, "pass");
  assert.deepEqual(got.findings, []);
  assert.deepEqual(got.facts, { judged: 3, searched: 3, found: 3 });
});

test("the bad card fails, and the two halves stay apart", () => {
  const got = grade(fixture().bad);
  assert.equal(got.status, "fail");
  assert.deepEqual(got.findings.map(({ kind, track }) => [kind, track]), [["not-searched", 2], ["not-found", 3]]);
  assert.deepEqual(got.facts, { judged: 3, searched: 2, found: 2 });
});

test("a song not found after the searches ran out is a fail that does not blame Spotify", () => {
  const missing = (spotifySearches: number) => {
    const { bad } = fixture();
    bad.evidence.spotifySearches = spotifySearches;
    return { status: grade(bad).status, detail: grade(bad).findings.find((f) => f.kind === "not-found")!.detail };
  };
  assert.deepEqual(missing(REQUEST_SEARCH_BUDGET), { status: "fail", detail: "not found, and the run had used all its searches" });
  assert.deepEqual(missing(REQUEST_SEARCH_BUDGET - 1), { status: "fail", detail: "Spotify could not find it" });
});

test("no resolution saved is unknown, never a pass", () => {
  for (const resolved of [null, undefined]) {
    const { good } = fixture();
    good.card.tracks[1].resolved = resolved;
    assert.equal(grade(good).status, "unknown");
    assert.deepEqual(kinds(good), ["not-checked 2"]);
    assert.equal(grade(good).facts!.found, 2);
  }
});

test("a sure failure outranks an unknown", () => {
  const { bad } = fixture();
  bad.card.tracks[0].resolved = null;
  assert.equal(grade(bad).status, "fail");
});

test("no evidence: only the Spotify half is graded, and the facts say so", () => {
  const { good, bad } = fixture();
  delete good.evidence;
  delete bad.evidence;
  assert.equal(grade(good).status, "pass");
  assert.deepEqual(grade(good).facts, { judged: 3, searched: null, found: 3, searchHalf: "not graded: no searches were saved" });
  assert.deepEqual(kinds(bad), ["not-found 3"]);
});

test("a run that saved its searches and made none is not missing evidence", () => {
  const { good } = fixture();
  good.evidence.searches = [];
  assert.equal(grade(good).status, "fail");
  assert.equal(grade(good).facts!.searched, 0);
});

test("a missing ref, 'none', or another row's ref is not from a search", () => {
  for (const ref of [undefined, "", "none", "a2"]) {
    const { good } = fixture();
    good.card.tracks[1].ref = ref;
    assert.deepEqual(kinds(good), ["not-searched 2"], String(ref));
  }
});

test("the same record spelled a little differently still counts as searched", () => {
  const { good } = fixture();
  good.card.tracks[1] = { ...good.card.tracks[1], artist: "Khruangbin", title: "Texas Sun (with Leon Bridges)" };
  assert.equal(grade(good).status, "pass");
});

test("an empty card is unknown", () => {
  const { good } = fixture();
  good.card.tracks = [];
  assert.equal(grade(good).status, "unknown");
});

// the edit: track 2 was swapped for a1's neighbour a2
const edit = () => {
  const { good } = fixture();
  const before = structuredClone(good.card);
  before.tracks[0].resolved = false; // not this edit's doing
  const card = structuredClone(before);
  card.tracks[1] = { ref: "a2", artist: "Nick Drake", title: "Pink Moon", note: "New.", resolved: true };
  const { evidence, ...entry } = good;
  return { ...entry, action: "refine", before, card, evidence: { ...evidence, thread: "fresh" } };
};

test("an edit is judged on the rows it changed", () => {
  const got = grade(edit());
  assert.equal(got.status, "pass");
  assert.deepEqual(got.facts, { judged: 1, searched: 1, found: 1 });
});

test("an edit that changed no row has nothing to ask about", () => {
  const entry = edit();
  entry.card = structuredClone(entry.before);
  assert.equal(tracks.grade(entry as any), null);
});

test("an edit with no before card uses the saved rows, or is unknown", () => {
  const { before: _, ...entry } = edit();
  assert.equal(grade({ ...entry, changed: [1] }).facts!.judged, 1);
  assert.equal(grade(entry).status, "unknown");
});

test("a continued edit may pick from the first conversation's searches", () => {
  const entry: any = edit();
  const first = entry.evidence;
  entry.evidence = { ...first, searches: [], thread: "continued", original: first };
  assert.equal(grade(entry).status, "pass");
  delete entry.evidence.original;
  assert.equal(grade(entry).status, "unknown", "what it saw before was not saved");
  entry.evidence = { ...first, searches: [], thread: "fresh", original: first };
  assert.equal(grade(entry).status, "fail", "a fresh thread never saw them");
});

test("a row that only moved or got a new note needs no new search, but must still be found", () => {
  const entry = edit();
  entry.evidence.searches = [];
  entry.card = structuredClone(entry.before);
  entry.card.tracks[2].note = "Reworded.";
  assert.equal(grade(entry).status, "pass");
  assert.deepEqual(grade(entry).facts, { judged: 1, searched: 0, found: 1, alreadyOnCard: 1 });
  entry.card.tracks[2].resolved = false;
  assert.deepEqual(kinds(entry), ["not-found 3"]);
});
