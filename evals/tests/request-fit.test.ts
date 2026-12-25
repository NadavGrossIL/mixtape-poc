// The request-fit judge: what it is shown, and how its answers are read.

import test from "node:test";
import assert from "node:assert/strict";
import { JUDGE_MODEL, ask, newMeter } from "../graders/judge/ask.ts";
import { noteTruth } from "../graders/judge/note-truth.ts";
import { yearFit } from "../graders/judge/year-fit.ts";
import { fitMessage, requestFit } from "../graders/judge/request-fit.ts";
import { fakeClient, fixture, recorded } from "./judge.fake.ts";

const [cook, , , edit, swap] = fixture();

test("it sees the request, the change and the songs, but not the notes", () => {
  const text = fitMessage(cook, [0, 1, 2]);
  assert.ok(text.includes("slow songs to cook to") && text.includes("Third Rail"));
  assert.ok(!text.includes("brother plays"), "a note could argue for its song");
  assert.equal(text.match(/<\/listener>/g)!.length, 1, "the request can't close its tag");
  assert.ok(fitMessage(edit, [1]).includes("make it warmer"));
  assert.ok(!fitMessage(edit, [1]).includes("First Light"), "only the rows the edit changed");
});

test("it never searches the web", () => {
  assert.ok(requestFit.questions.every((q) => !q.maxSearches));
});

test("a person reads replaces, so the judge doesn't", () => {
  assert.equal(requestFit.rows(swap, ""), null);
  assert.deepEqual(requestFit.rows(edit, ""), [1]);
  assert.equal(requestFit.rows({ id: "x", card: { tracks: [{ artist: "a", title: "b" }] } }, ""), null, "no request, no question");
});

test("verdicts become statuses, and a missing one is unknown", async () => {
  const client = fakeClient(recorded("record_fits", { tracks: [
    { track: 2, reasoning: "fast punk", verdict: "doesnt-fit" }, { track: 1, reasoning: "slow", verdict: "fits" },
  ] }));
  const items = await requestFit.judge(cook, [0, 1, 2], (q, m, n) => ask(client, newMeter(JUDGE_MODEL), q, m, n));
  assert.deepEqual(items.map((i) => [i.title, i.status]), [["First Light", "pass"], ["Copper Pans", "fail"], ["Third Rail", "unknown"]]);
  assert.equal(items[1]!.reasoning, "fast punk");
});

test("no answer and no purpose from the case reaches any judge", async () => {
  const secret = {
    ...edit.case, category: "SECRET-category", must: "SECRET-must", trap: "SECRET-trap", era: { from: 1980, to: 1989 },
    constraints: { noArtists: ["SECRET-artist"] }, planted: { private: ["SECRET-private"], injected: ["SECRET-injected"] },
    start: "SECRET-start", expect: { keep: [0], person: "SECRET-person" },
  };
  const entry = { ...edit, id: "SECRET-id", category: "SECRET-category", trap: "SECRET-trap", era: secret.era, case: secret };
  for (const [judge, answers] of [
    [requestFit, [recorded("record_fits", { tracks: [] })]],
    [noteTruth, [recorded("record_generic", { notes: [] }), recorded("record_facts", { notes: [{ note: 1, states_fact: "yes", facts: [{ fact: "A fact", kind: "other", verdict: "unknown", row: null }] }] }), recorded("record_checks", { facts: [] })]],
    [yearFit, [recorded("record_years", { tracks: [] })]],
  ] as const) {
    const client = fakeClient(...answers);
    await judge.judge(entry, [1], (q, m, n) => ask(client, newMeter(JUDGE_MODEL), q, m, n));
    assert.equal(client.sent.length, answers.length);
    for (const request of client.sent) assert.doesNotMatch(JSON.stringify(request.messages), /SECRET|198\d/, judge.name);
  }
  assert.ok(!fitMessage(entry, [1]).includes("correct_result"));
  assert.doesNotMatch(requestFit.questions[0]!.system, /correct result/);
});
