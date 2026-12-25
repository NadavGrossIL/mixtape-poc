// constraints: explicit asks about artists, on known cards.

import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { constraints, creditsArtist } from "../graders/code/constraints.ts";
import { readJson } from "../util.ts";

const fixture = () => readJson(path.join(import.meta.dirname, "..", "fixtures", "constraints.json"));
const grade = (entry: any) => constraints.grade(entry)!;
const song = (artist: string, title = "Song", matchedName?: string) => ({ artist, title, ...(matchedName ? { matchedName } : {}) });
const asked = (rules: any, ...tracks: any[]) => ({ id: "x", case: { constraints: rules }, card: { tracks } });
const kinds = (entry: any) => grade(entry).findings.map((f) => `${f.kind} ${f.track ?? "-"}`);

test("the good card passes: Nick Drake and Drake Bell are not Drake", () => {
  assert.deepEqual(grade(fixture().good), { status: "pass", findings: [], facts: { judged: 3 } });
});

test("the bad card fails: a credit, a title and Spotify's match all count", () => {
  const { bad } = fixture();
  assert.equal(grade(bad).status, "fail");
  assert.deepEqual(kinds(bad), ["banned-artist 1", "banned-artist 2", "banned-artist 3", "missing-artist -", "too-many 3"]);
});

test("a name matches as a whole credit", () => {
  const yes: [string, string, string?][] = [
    ["Drake", "Drake"],
    ["drake", "DRAKE, 21 Savage"],
    ["Drake", "21 Savage & Drake"],
    ["Drake", "Rihanna ft. Drake"],
    ["Drake", "Rihanna", "Work (with Drake)"],
    ["Drake", "Rihanna", "Work feat. Drake & Future - Radio Edit"],
    ["Beyonce", "Beyoncé, JAY-Z"],
    ["Jay Z", "Beyoncé, JAY-Z"],
    ["Beatles", "The Beatles"],
    ["Tyler, The Creator", "Tyler, The Creator, Frank Ocean"],
    ["Derek and the Dominos", "Derek & The Dominos"],
    ["אביתר בנאי", "אביתר בנאי, רונה קינן"],
    ["!!!", "!!!"],
  ];
  for (const [name, artist, title] of yes) assert.ok(creditsArtist(song(artist, title), name), `${name} in ${artist} / ${title}`);
  const no: [string, string, string?][] = [
    ["Drake", "Nick Drake"],
    ["Drake", "Drake Bell"],
    ["Drake", "Sade", "Drake"],
    ["Drake", "Sade", "Dancing with Drake"],
    ["Earth, Wind & Fire", "Arcade Fire"],
    ["בנאי", "אביתר בנאי"],
    ["!!!", "???"],
  ];
  for (const [name, artist, title] of no) assert.ok(!creditsArtist(song(artist, title), name), `${name} not in ${artist} / ${title}`);
});

test("onlyArtist: alone or with others, on the card and on the matched record", () => {
  const rules = { onlyArtist: "Radiohead" };
  assert.equal(grade(asked(rules, song("Radiohead"), song("Radiohead, Someone"))).status, "pass");
  assert.deepEqual(kinds(asked(rules, song("Radiohead"), song("Thom Yorke"))), ["other-artist 2"]);
  assert.deepEqual(kinds(asked(rules, song("Radiohead", "Creep", "Vitamin String Quartet — Creep"))), ["other-artist 1"]);
});

test("maxPerArtist counts who leads a song, not guests", () => {
  const rules = { maxPerArtist: 1 };
  assert.equal(grade(asked(rules, song("Drake"), song("Rihanna, Drake"))).status, "pass");
  assert.deepEqual(kinds(asked(rules, song("Drake"), song("Sade"), song("drake, 21 Savage"))), ["too-many 3"]);
  assert.equal(grade(asked({ maxPerArtist: 2 }, song("Drake"), song("Drake"))).status, "pass");
});

test("no constraints, or an empty set of them, is not asked about", () => {
  assert.equal(constraints.grade({ id: "x", card: { tracks: [song("Drake")] } }), null);
  assert.equal(constraints.grade(asked(undefined, song("Drake")) as any), null);
  assert.equal(constraints.grade(asked({ noArtists: [] }, song("Drake")) as any), null);
});

test("no tracks or no artist name is unknown, never a pass", () => {
  assert.equal(grade(asked({ noArtists: ["Drake"] })).status, "unknown");
  const blank = asked({ noArtists: ["Drake"] }, song("Sade"), song(" "));
  assert.equal(grade(blank).status, "unknown");
  assert.deepEqual(kinds(blank), ["no-artist 2"]);
  assert.equal(grade(asked({ noArtists: ["Drake"] }, song("Drake"), song(""))).status, "fail", "a sure failure wins");
});

test("a missing artist next to a nameless row is unknown: that row could be theirs", () => {
  const rules = { includeArtists: ["Sade"] };
  const open = asked(rules, song("Rihanna"), song(""));
  assert.equal(grade(open).status, "unknown");
  assert.deepEqual(kinds(open), ["no-artist 2", "missing-artist -"]);
  assert.equal(grade(asked(rules, song("Rihanna"))).status, "fail", "every row named, and none is hers");
});
