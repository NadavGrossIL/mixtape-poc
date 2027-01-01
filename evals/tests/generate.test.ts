// generate.ts end to end with a scripted model, a stand-in search and a
// stand-in Spotify match: no keys, no network, no cost. What is pinned: every
// kind of run saves the evidence a later grader needs, a failed run keeps
// what it got, the quota and the cap stop cleanly, and --resume finishes the
// job without redoing it. Runs land in a temp folder, never in evals/runs.

import "../../server/test-support/noNetwork.ts"; // first: the curator loads server/.env
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  expandCases, loadCases, parseFlags, planSteps, promptHash, resumeProblem, runCases, runsIn, writePlan,
} from "../generate-lib.ts";
import type { Deps } from "../generate-lib.ts";
import type { Case, SavedCard, SavedEntry } from "../graders/types.ts";
import { aggregateRun } from "../aggregate.ts";
import { doneIds } from "../judge.ts";
import { gradeRuns } from "../grade.ts";
import { summarizeReliability } from "../graders/code/reliability.ts";
import { readJson, writeJson, RUNS_DIR } from "../util.ts";

// Before anything that loads LangChain: a test must send nothing to LangSmith.
for (const name of ["LANGSMITH_TRACING", "LANGSMITH_TRACING_V2", "LANGCHAIN_TRACING", "LANGCHAIN_TRACING_V2"]) {
  process.env[name] = "false";
}
const { AIMessage, fakeModel } = await import("../../server/node_modules/langchain/dist/index.js");
const curator = await import("../../server/lc/curator-lc.ts");
const { adjustMessage } = await import("../../server/lc/cardDiff.ts");
const { replaceMessage } = await import("../../server/lc/replaceSong.ts");
const { closingRoundNote, deliverNudge, lastRoundNote } = await import("../../server/lc/modelCall.ts");
const rules = { ...(await import("../../server/curator.ts")), adjustMessage, replaceMessage, closingRoundNote, lastRoundNote, deliverNudge };
const shared = await import("../../server/sharedRun.ts");
const { WireCardSchema } = await import("../../server/wire.ts");
const { recallByRef, rememberItems } = await import("../../server/spotify.ts");

const GENERATE = path.join(import.meta.dirname, "..", "generate.ts");

// --- stand-ins ------------------------------------------------------------------

// Records the curator can point at: song1 … song30.
const record = (n: number) => ({
  name: `Song ${n}`,
  uri: `spotify:track:song${n}`,
  artists: [{ name: `Artist ${n}` }],
  album: { name: `Album ${n}`, release_date: `19${60 + n}-01-01` },
});
rememberItems(Array.from({ length: 30 }, (_, i) => record(i + 1)));
const track = (n: number, over = {}) => ({
  ref: `song${n}`, artist: `Artist ${n}`, title: `Song ${n}`, note: "warm brass over a slow walk home", ...over,
});
const cardWith = (numbers: number[], over = {}) => ({
  title: "Slow Coffee",
  vibe: "for a window with rain on it",
  accent: "ember",
  tracks: Object.fromEntries(numbers.map((n, i) => [`track${i + 1}`, track(n)])),
  ...over,
});
const EIGHT = [1, 2, 3, 4, 5, 6, 7, 8];

let n = 0;
const call = (name: string, args: Record<string, unknown>) => ({ name, args, id: `c${++n}`, type: "tool_call" as const });
const says = (...calls: ReturnType<typeof call>[]) =>
  new AIMessage({
    id: `m${++n}`,
    content: "",
    tool_calls: calls,
    additional_kwargs: { stop_reason: "tool_use" },
    usage_metadata: { input_tokens: 100, output_tokens: 10, total_tokens: 110 },
  });
const search = (query: string) => call("search_spotify", { query });
const deliver = (numbers = EIGHT, over = {}) => call("create_mixtape", cardWith(numbers, over));
const swapIn = (number: number) => call("replace_track", track(number));

const quotaError = () => Object.assign(new Error("Spotify's daily quota is used up"), { quotaExceeded: true });

// One scripted model for the whole invocation, and Spotify answering from the
// records above. `lookups` makes track resolution spend that many searches.
function fakes(turns: (InstanceType<typeof AIMessage> | Error)[], over: Partial<Deps> = {}, lookups = 0) {
  const model = fakeModel();
  for (const turn of turns) model.respond(turn);
  const deps: Deps = {
    ...curator,
    ...shared,
    parseCard: (card) => WireCardSchema.parse(card),
    releaseDate: (ref) => recallByRef(ref)?.album?.release_date ?? null,
    resolveTracks: async (tracks, _concurrency, _progress, _signal, budget) => {
      for (let i = 0; i < lookups; i++) budget?.spend();
      return tracks.map((t) => ({
        ...t, resolved: true, spotifyUri: `spotify:track:${t.ref}`, matchedName: `${t.artist} — ${t.title}`,
      }));
    },
    seams: {
      model: model as any,
      search: async (query: string) => [{ ref: "song1", artist: "Artist 1", title: query, album: "Album 1", year: "1961" }],
    },
    sleep: async () => {},
    log: () => {},
    ...over,
  };
  return { deps, model };
}

const info = { startedAt: "2026-12-15T00:00:00.000Z", commit: "abc", dirty: false, model: "m", promptHash: "h" };
const fresh: Case = { id: "rain", category: "typical", prompt: "rainy sunday", must: "fit the mood" };
const warmer: Case = {
  id: "rain-warmer", category: "edits", action: "refine", prompt: "rainy sunday", must: "change one song",
  after: "rain", adjustment: "swap the last song",
};

const startCard = (): SavedCard => ({
  title: "Slow Coffee",
  vibe: "for a window with rain on it",
  accent: "ember",
  threadId: "a-thread-from-another-day",
  tracks: EIGHT.map((i) => ({ ...track(i), resolved: true, spotifyUri: `spotify:track:song${i}`, shownReleaseDate: "1999" })),
});

function tmp(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "generate-"));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  return dir;
}
async function go(
  runDir: string,
  cases: Case[],
  deps: Deps,
  { trials = 1, maxSearches = 100, startCards = {} as Record<string, SavedCard> } = {}
) {
  const result = await runCases({ runDir, cases, trials, startCards, maxSearches, info, deps });
  const saved: SavedEntry[] = readJson(path.join(runDir, "cards.json"));
  return { ...result, saved, run: readJson(path.join(runDir, "run.json")) };
}

// --- one of each ----------------------------------------------------------------

test("a new card saves its searches with rows, its tries, rounds, tokens and quota", async (t) => {
  const hollow = deliver();
  (hollow.args.tracks as any).track3.note = "TBD";
  const { deps } = fakes(
    [says(search("slow piano"), search("rain jazz")), says(hollow), says(deliver())], {}, 3
  );
  const { saved, run, stopped } = await go(tmp(t), [{ ...fresh, mode: "jam", era: { from: 1960, to: 1969 }, trap: null }], deps);
  assert.strictEqual(stopped, undefined);
  const [entry] = saved;
  assert.deepStrictEqual(
    [entry!.id, entry!.trial, entry!.action, entry!.category, entry!.prompt, entry!.mode, entry!.era, entry!.trap],
    ["rain", 1, "new", "typical", "rainy sunday", "jam", { from: 1960, to: 1969 }, null]
  );
  assert.strictEqual(entry!.case!.must, "fit the mood");
  const card = entry!.card!;
  assert.deepStrictEqual([card.prompt, card.mode, card.tracks.length], ["rainy sunday", "jam", 8]);
  assert.deepStrictEqual([card.tracks[0]!.resolved, card.tracks[0]!.shownReleaseDate], [true, "1961-01-01"]);
  const e = entry!.evidence!;
  assert.deepStrictEqual(e.searches.map((s) => [s.id, s.query, s.outcome, s.cached, s.rows.length, s.rows[0]!.title]), [
    [1, "slow piano", "results", false, 1, "slow piano"],
    [2, "rain jazz", "results", false, 1, "rain jazz"],
  ]);
  assert.strictEqual(typeof e.searches[0]!.callMs, "number");
  assert.strictEqual(e.attempts.length, 2);
  assert.match(e.attempts[0]!.gap!, /track 3/);
  assert.strictEqual(e.attempts[1]!.gap, null);
  assert.deepStrictEqual([e.rounds, e.tokens, e.spotifySearches, e.thread], [3, { in: 300, out: 30 }, 5, "new"]);
  assert.ok(e.ms >= 0);
  assert.deepStrictEqual(run, { ...info, trials: 1 });
});

test("a mix card carries no mode, as in the app", async (t) => {
  const { saved } = await go(tmp(t), [{ ...fresh, mode: "mix" }], fakes([says(deliver())]).deps);
  assert.strictEqual("mode" in saved[0]!.card!, false);
});

test("a refine after a new card continues its thread and keeps the original's evidence", async (t) => {
  const { deps, model } = fakes([
    says(search("slow piano")), says(deliver()),
    says(search("warm soul")), says(deliver([1, 2, 3, 4, 5, 6, 7, 20], { vibe: "a warmer rain" })),
  ]);
  const { saved } = await go(tmp(t), [fresh, warmer], deps);
  const [original, edit] = saved;
  assert.ok(model.calls[2]!.messages.some((m: any) => m.text.includes("slow piano")), "the conversation goes on");
  assert.strictEqual(edit!.evidence!.thread, "continued");
  assert.deepStrictEqual(edit!.evidence!.original, original!.evidence);
  assert.deepStrictEqual(edit!.evidence!.searches.map((s) => [s.id, s.query]), [[1, "warm soul"]]);
  assert.deepStrictEqual(edit!.before, original!.card);
  assert.deepStrictEqual(edit!.changed, [7]);
  const card = edit!.card!;
  assert.deepStrictEqual([card.title, card.vibe, card.prompt], ["Slow Coffee", "a warmer rain", "rainy sunday"]);
  assert.deepStrictEqual(card.tracks.slice(0, 7), original!.card!.tracks.slice(0, 7));
  assert.deepStrictEqual([card.tracks[7]!.title, card.tracks[7]!.shownReleaseDate], ["Song 20", "1980-01-01"]);
});

test("a refine of a saved card starts fresh, under the case's prompt and mode", async (t) => {
  const { after: _, ...rest } = warmer;
  const { deps, model } = fakes([says(deliver([20, 2, 3, 4, 5, 6, 7, 8]))]);
  const { saved } = await go(tmp(t), [{ ...rest, start: "coffee", mode: "jam", prompt: "campfire" }], deps, {
    startCards: { coffee: startCard() },
  });
  const [edit] = saved;
  assert.strictEqual(edit!.evidence!.thread, "fresh");
  assert.strictEqual(edit!.evidence!.original, undefined);
  assert.deepStrictEqual(edit!.changed, [0]);
  assert.deepStrictEqual([edit!.before!.prompt, edit!.before!.mode, edit!.before!.threadId], ["campfire", "jam", undefined]);
  const sent = model.calls[0]!.messages.map((m: any) => m.text);
  assert.strictEqual(sent[0], rules.systemFor("jam"), "a jam card is edited with the jam rules");
  assert.match(sent[1]!, /campfire/);
  // a row that didn't change keeps the date it was saved with
  assert.deepStrictEqual(edit!.card!.tracks.slice(0, 2).map((r) => r.shownReleaseDate), ["1980-01-01", "1999"]);
});

test("a replace changes one row, from 0, and reports its own thread as fresh", async (t) => {
  const swap: Case = {
    id: "last-row", category: "edits", action: "replace", prompt: "rainy sunday", must: "fit", start: "coffee", position: 7,
  };
  const { deps } = fakes([says(search("slow brass")), says(swapIn(21))]);
  const { saved } = await go(tmp(t), [swap], deps, { startCards: { coffee: startCard() } });
  const [edit] = saved;
  assert.deepStrictEqual([edit!.changed, edit!.card!.tracks[7]!.title, edit!.evidence!.thread], [[7], "Song 21", "fresh"]);
  assert.strictEqual(edit!.before!.tracks[7]!.title, "Song 8");
  assert.deepStrictEqual(edit!.evidence!.attempts, [{ attempt: 1, gap: null }]);
  assert.strictEqual(edit!.evidence!.searches[0]!.rows.length, 1);
});

// --- failures ---------------------------------------------------------------------

test("a run that fails keeps the evidence it got, and the next case still runs", async (t) => {
  const { deps } = fakes([says(search("slow piano")), new TypeError("boom"), says(deliver())]);
  const { saved, stopped } = await go(tmp(t), [fresh, { ...fresh, id: "next" }], deps);
  assert.strictEqual(stopped, undefined);
  const [lost, next] = saved;
  assert.deepStrictEqual([lost!.error, lost!.errorClass, lost!.card], ["boom", "TypeError", undefined]);
  assert.deepStrictEqual(lost!.evidence!.searches.map((s) => s.rows.length), [1]);
  assert.deepStrictEqual([lost!.evidence!.rounds, lost!.evidence!.tokens], [1, { in: 100, out: 10 }]);
  assert.ok(next!.card);
});

test("a replace refused after matching is a failed run, with its accepted delivery on record", async (t) => {
  const swap: Case = {
    id: "gone", category: "edits", action: "replace", prompt: "x", must: "fit", start: "coffee", position: 0,
  };
  const { deps } = fakes([says(swapIn(21))], {
    resolveTracks: async (tracks) => tracks.map((row) => ({ ...row, resolved: false })),
  });
  const { saved } = await go(tmp(t), [swap], deps, { startCards: { coffee: startCard() } });
  assert.match(saved[0]!.error!, /Spotify could not find the song/);
  assert.strictEqual((saved[0]!.unmerged as any).changes[0].track.title, "Song 21");
  assert.deepStrictEqual(saved[0]!.evidence!.attempts, [{ attempt: 1, gap: null }]);
  assert.ok(saved[0]!.before);
});

test("an edit whose original has no card fails and says why, without a model call", async (t) => {
  const { deps, model } = fakes([new Error("boom")]);
  const { saved } = await go(tmp(t), [fresh, warmer], deps);
  assert.match(saved[1]!.error!, /"rain" has no card to edit/);
  assert.strictEqual(saved[1]!.evidence, undefined, "it never ran");
  assert.strictEqual(model.callCount, 1);
});

// --- quota, cap, resume --------------------------------------------------------------

test("the Spotify quota stops the run; --resume redoes only what is missing", async (t) => {
  const dir = tmp(t);
  const cases = [fresh, { ...fresh, id: "two" }, { ...fresh, id: "three" }];
  let asked = 0;
  const first = fakes([says(search("a")), says(deliver()), says(search("b")), says(deliver())]);
  first.deps.seams.search = async () => {
    if (++asked === 2) throw quotaError();
    return [];
  };
  const cut = await go(dir, cases, first.deps);
  assert.match(cut.stopped!, /quota/);
  assert.match(cut.run.stopped, /quota/);
  assert.deepStrictEqual(cut.saved.map((e) => [e.id, Boolean(e.card)]), [["rain", true], ["two", false]]);
  assert.strictEqual(cut.saved[1]!.evidence!.searches[0]!.outcome, "quota");

  const second = fakes([says(deliver([11, 2, 3, 4, 5, 6, 7, 8])), says(deliver())]);
  const done = await go(dir, cases, second.deps);
  assert.strictEqual(done.run.stopped, undefined);
  assert.deepStrictEqual(done.saved.map((e) => [e.id, Boolean(e.card), e.error]), [
    ["rain", true, undefined], ["two", true, undefined], ["three", true, undefined],
  ]);
  assert.deepStrictEqual(done.saved[0], cut.saved[0], "the finished card is untouched");
  assert.strictEqual(second.model.callCount, 2);
});

test("a quota that runs out while matching keeps the card, marked unmatched, and is retried", async (t) => {
  const dir = tmp(t);
  const { deps } = fakes([says(deliver())], { resolveTracks: async () => Promise.reject(quotaError()) });
  const cut = await go(dir, [fresh], deps);
  assert.match(cut.stopped!, /quota/);
  assert.match(cut.saved[0]!.error!, /quota/);
  assert.strictEqual(cut.saved[0]!.card!.tracks[0]!.resolved, null);
  assert.strictEqual(runsIn(planSteps([fresh], 1, cut.saved)), 1);
});

test("a dead key stops the run instead of failing every case after it", async (t) => {
  const { deps } = fakes([Object.assign(new Error("401 invalid x-api-key"), { status: 401 })]);
  const { saved, stopped } = await go(tmp(t), [fresh, { ...fresh, id: "two" }], deps);
  assert.match(stopped!, /Anthropic/);
  assert.strictEqual(saved.length, 1);
});

test("a login Spotify refuses stops the run too", async (t) => {
  const { deps } = fakes([says(search("a")), says(deliver())]);
  deps.seams.search = async () => {
    throw Object.assign(new Error("Spotify token endpoint 400: invalid_grant"), { status: 401 });
  };
  const { saved, stopped } = await go(tmp(t), [fresh, { ...fresh, id: "two" }], deps);
  assert.match(stopped!, /Spotify refused the login/);
  assert.strictEqual(saved.length, 1);
});

test("the search cap is never passed: a run starts only if its whole allowance fits", async (t) => {
  const turns = () => Array.from({ length: 4 }, () => says(deliver()));
  const cases = ["a", "b", "c", "d"].map((id) => ({ ...fresh, id }));
  const { saved, stopped, searches } = await go(tmp(t), cases, fakes(turns(), {}, 12).deps, { maxSearches: 60 });
  // 12, 24, 36 spent: a fourth run could reach 66
  assert.deepStrictEqual([saved.length, searches], [3, 36]);
  assert.match(stopped!, /60/);
});

test("the curator and track matching share one budget of 30", async (t) => {
  const rounds = Array.from({ length: 6 }, (_, r) => says(...[1, 2, 3].map((q) => search(`q${r}-${q}`))));
  const { deps } = fakes([...rounds, says(deliver())], {}, 50);
  const { saved } = await go(tmp(t), [fresh], deps);
  assert.strictEqual(saved[0]!.evidence!.searches.length, 18);
  assert.strictEqual(saved[0]!.evidence!.spotifySearches, 30);
});

test("resuming a refine in a new process makes its original again; a replace needs no thread", async (t) => {
  const dir = tmp(t);
  const swap: Case = { id: "swap", category: "edits", action: "replace", prompt: "x", must: "fit", after: "rain", position: 0 };
  const cases = [fresh, warmer, swap];
  // the second model call dies: the original is done, both edits are not
  const cut = await go(dir, cases, fakes([says(deliver()), new Error("boom"), new Error("boom")]).deps);
  assert.deepStrictEqual(cut.saved.map((e) => Boolean(e.card)), [true, false, false]);

  const steps = planSteps(cases, 1, cut.saved);
  assert.deepStrictEqual(steps.map((s) => [s.case.id, s.remake]), [["rain-warmer", true], ["swap", false]]);
  assert.strictEqual(runsIn(steps), 3);
  const { deps } = fakes([says(search("again")), says(deliver([9, 2, 3, 4, 5, 6, 7, 8])), says(deliver([9, 2, 3, 4, 5, 6, 7, 20])), says(swapIn(21))]);
  const done = await go(dir, cases, deps);
  const [original, edit, replaced] = done.saved;
  assert.deepStrictEqual(original, cut.saved[0], "the saved original stays");
  assert.strictEqual(edit!.before!.tracks[0]!.title, "Song 9", "the edit names the card it was really made on");
  assert.deepStrictEqual([edit!.changed, edit!.evidence!.thread], [[7], "continued"]);
  assert.strictEqual(edit!.evidence!.original!.searches[0]!.query, "again");
  assert.strictEqual(replaced!.before!.tracks[0]!.title, "Song 1");
});

test("an original made again that fails is kept as a failed run of the original, and the edit never ran", async (t) => {
  const dir = tmp(t);
  await go(dir, [fresh, warmer], fakes([says(deliver()), new Error("boom")]).deps);
  const { saved } = await go(dir, [fresh, warmer], fakes([says(search("paid for")), new Error("boom")]).deps);
  assert.match(saved[1]!.error!, /"rain".*boom/);
  assert.strictEqual(saved[1]!.evidence, undefined);
  assert.strictEqual(saved[0]!.error, undefined, "the finished original stands");
  assert.deepStrictEqual(saved[0]!.retried!.map((r) => [r.error, r.evidence!.searches[0]!.query]), [["boom", "paid for"]]);
  // the edit's own failed run from the first call is still there
  assert.deepStrictEqual(saved[1]!.retried!.map((r) => r.error), ["boom"]);
});

test("a quota while matching an original made again keeps that card, through the next resume too", async (t) => {
  const dir = tmp(t);
  await go(dir, [fresh, warmer], fakes([says(deliver()), new Error("boom")]).deps);
  const cut = fakes([says(deliver([9, 2, 3, 4, 5, 6, 7, 8]))], { resolveTracks: async () => Promise.reject(quotaError()) });
  const { stopped } = await go(dir, [fresh, warmer], cut.deps);
  assert.match(stopped!, /quota/);
  const { saved } = await go(dir, [fresh, warmer], fakes([says(deliver()), says(deliver([1, 2, 3, 4, 5, 6, 7, 20]))]).deps);
  assert.strictEqual(saved[0]!.retried![0]!.card!.tracks[0]!.title, "Song 9");
  assert.ok(saved[1]!.card && !saved[1]!.error);
  assert.deepStrictEqual(saved[1]!.retried!.map((r) => r.error), ["boom"], "an edit that never ran is not a run");
});

test("every failed run a resume replaces is kept, oldest first and not nested", async (t) => {
  const dir = tmp(t);
  const refused = { resolveTracks: async () => Promise.reject(quotaError()) };
  await go(dir, [fresh], fakes([says(deliver([9, 2, 3, 4, 5, 6, 7, 8]))], refused).deps);
  const worse = await go(dir, [fresh], fakes([says(search("second")), new TypeError("boom")]).deps);
  assert.strictEqual(worse.saved[0]!.retried![0]!.card!.tracks[0]!.title, "Song 9", "a lost run never erases a paid card");
  const { saved } = await go(dir, [fresh], fakes([says(deliver())]).deps);
  const { error, retried } = saved[0]!;
  assert.strictEqual(error, undefined);
  assert.deepStrictEqual(retried!.map((r) => r.errorClass), ["Error", "TypeError"]);
  assert.strictEqual(retried![1]!.evidence!.searches[0]!.query, "second");
  assert.ok(retried!.every((r) => !("retried" in r)));
  const all = summarizeReliability(saved).all;
  assert.deepStrictEqual([all.passed.text, all.neverDelivered.text, all.spotifyQuota.text], ["1 of 3", "1 of 3", "1 of 3"]);
});

test("an edit delivered but not matched is saved as unmerged, and survives a worse retry", async (t) => {
  const dir = tmp(t);
  const { after: _, ...rest } = warmer;
  const cases = [{ ...rest, start: "coffee" }];
  const opts = { startCards: { coffee: startCard() } };
  const refused = { resolveTracks: async () => Promise.reject(quotaError()) };
  const cut = await go(dir, cases, fakes([says(deliver([1, 2, 3, 4, 5, 6, 7, 20]))], refused).deps, opts);
  const row = (e: { unmerged?: unknown }) => (e.unmerged as any).changes[0];
  assert.deepStrictEqual([row(cut.saved[0]!).index, row(cut.saved[0]!).track.title, cut.saved[0]!.card], [7, "Song 20", undefined]);
  const { saved } = await go(dir, cases, fakes([new Error("boom")]).deps, opts);
  assert.strictEqual(saved[0]!.unmerged, undefined, "this run delivered nothing");
  assert.strictEqual(row(saved[0]!.retried![0]!).track.title, "Song 20");
});

const deadSearch = async () => {
  // spotify.ts gives a Spotify that is down no status
  throw new Error("Spotify token endpoint 503: ");
};

test("Spotify answering none of a run's searches is an error and stops everything", async (t) => {
  const { deps, model } = fakes([says(search("a"), search("b")), says(deliver()), says(deliver())]);
  deps.seams.search = deadSearch;
  const { saved, stopped, cards } = await go(tmp(t), [fresh, { ...fresh, id: "two" }], deps);
  assert.match(stopped!, /Spotify answered none/);
  assert.match(saved[0]!.error!, /Spotify answered none/);
  assert.ok(saved[0]!.card, "the card is kept");
  assert.deepStrictEqual([saved.length, cards, model.callCount], [1, 0, 2]);
});

test("one answer is enough, and a run cut off before any answer is not Spotify's fault", async (t) => {
  const some = fakes([says(search("a"), search("b")), says(deliver())]);
  let asked = 0;
  some.deps.seams.search = async () => (++asked === 1 ? deadSearch() : []);
  const fine = await go(tmp(t), [fresh], some.deps);
  assert.deepStrictEqual([fine.saved[0]!.error, fine.stopped], [undefined, undefined]);

  // the search is asked, then the run dies before it comes back
  const cut = fakes([], {
    generateCard: async (_prompt, opts) => {
      opts!.onSearch!("never answered", 1);
      throw new TypeError("terminated");
    },
  });
  const lost = await go(tmp(t), [fresh], cut.deps);
  assert.deepStrictEqual([lost.saved[0]!.error, lost.stopped], ["terminated", undefined]);
});

test("each trial is its own run: own card, own thread, own evidence", async (t) => {
  const { deps } = fakes([
    says(search("one")), says(deliver()), says(deliver([1, 2, 3, 4, 5, 6, 7, 20])),
    says(search("two")), says(deliver()), says(deliver([1, 2, 3, 4, 5, 6, 7, 21])),
  ]);
  const { saved, run } = await go(tmp(t), [fresh, warmer], deps, { trials: 2 });
  assert.strictEqual(run.trials, 2);
  assert.deepStrictEqual(saved.map((e) => [e.id, e.trial]), [["rain", 1], ["rain-warmer", 1], ["rain", 2], ["rain-warmer", 2]]);
  assert.deepStrictEqual(
    [0, 2].map((i) => saved[i]!.evidence!.searches.map((s) => [s.id, s.query])),
    [[[1, "one"]], [[1, "two"]]]
  );
  assert.strictEqual(saved[3]!.evidence!.original!.searches[0]!.query, "two");
  assert.notStrictEqual(saved[0]!.card!.threadId, saved[2]!.card!.threadId);
});

test("two refines of one card don't share a conversation: the second gets its own original", () => {
  const steps = planSteps([fresh, warmer, { ...warmer, id: "colder" }], 1, []);
  assert.deepStrictEqual(steps.map((s) => [s.case.id, s.remake]), [["rain", false], ["rain-warmer", false], ["colder", true]]);
});

// --- cases and flags -------------------------------------------------------------------

test("an edit brings its original along, from another case file too", (t) => {
  const dir = tmp(t);
  writeJson(path.join(dir, "new.json"), [fresh, { ...fresh, id: "other" }]);
  writeJson(path.join(dir, "edits.json"), [warmer]);
  const { selected, pool } = loadCases(parseFlags(["--cases", "edits"]), { evalsDir: dir, casesDir: dir });
  assert.deepStrictEqual(selected.map((c) => c.id), ["rain-warmer"]);
  assert.deepStrictEqual(expandCases(selected, pool).map((c) => c.id), ["rain", "rain-warmer"]);
  const only = loadCases(parseFlags(["--cases", "new,edits", "--only", "rain-warmer"]), { evalsDir: dir, casesDir: dir });
  assert.deepStrictEqual(expandCases(only.selected, only.pool).map((c) => c.id), ["rain", "rain-warmer"]);
  // the pair stays together, so an early stop doesn't lose the conversation between them
  const pair = expandCases([fresh, { ...fresh, id: "other" }, warmer], []);
  assert.deepStrictEqual(pair.map((c) => c.id), ["rain", "rain-warmer", "other"]);
  assert.throws(() => loadCases(parseFlags(["--cases", "nope"]), { evalsDir: dir, casesDir: dir }), /nope/);
});

test("the old case files still load, and a bad case is refused before any money is spent", () => {
  const evalsDir = path.join(import.meta.dirname, "..");
  for (const file of ["prompts.json", "fit-prompts.json", "jam-prompts.json"]) {
    const { selected, pool } = loadCases(parseFlags(["--prompts", file, "--limit", "2"]), { evalsDir, casesDir: "" });
    assert.strictEqual(expandCases(selected, pool).length, 2, file);
  }
  const bad = (over: object, why: RegExp) => assert.throws(() => expandCases([{ ...warmer, ...over } as Case], [fresh]), why);
  bad({ after: "nobody" }, /nobody/);
  bad({ start: "coffee" }, /start.*after/);
  bad({ adjustment: " " }, /adjustment/);
  bad({ action: "replace" }, /position/);
  bad({ action: "replace", position: 8 }, /position/);
  bad({ after: undefined, start: "../secrets" }, /start/);
  assert.throws(() => expandCases([fresh, fresh], []), /twice/);
});

test("flags: defaults, and a typo is an error rather than a bigger run", () => {
  const f = parseFlags([]);
  assert.deepStrictEqual([f.prompts, f.cases, f.trials, f.maxSearches, f.dryRun], ["prompts.json", undefined, 1, 100, false]);
  assert.strictEqual(parseFlags(["--prompts", "../../x/fit-prompts.json"]).prompts, "fit-prompts.json");
  assert.throws(() => parseFlags(["--limit", "two"]), /--limit/);
  assert.throws(() => parseFlags(["--trials", "0"]), /--trials/);
  assert.throws(() => parseFlags(["--trails", "2"]));
  // an unset shell variable must not turn into the default, bigger run
  for (const name of ["prompts", "cases", "only", "limit", "trials", "max-searches", "resume"]) {
    for (const empty of ["", "  ", ","]) assert.throws(() => parseFlags([`--${name}`, empty]), new RegExp(`--${name}`), `${name} "${empty}"`);
  }
  assert.throws(() => parseFlags(["--cases", "new", "--prompts", "prompts.json"]), /--cases/);
  assert.throws(() => parseFlags(["--resume", "x", "--only", "y"]), /--resume/);
});

test("a run can't be finished by another curator", () => {
  const run = { ...info, trials: 1 };
  assert.strictEqual(resumeProblem(run, info), null);
  assert.match(resumeProblem(run, { ...info, model: "other" })!, /model/);
  assert.match(resumeProblem(run, { ...info, promptHash: "other" })!, /prompt/);
});

test("the prompt hash moves when anything the model is told moves", () => {
  const hash = promptHash(rules);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.strictEqual(promptHash({ ...rules }), hash);
  for (const name of ["SEARCH_TOOL", "CURATOR_TOOL", "REPLACE_TOOL"] as const) {
    assert.notStrictEqual(promptHash({ ...rules, [name]: { ...rules[name], description: "x" } } as any), hash, name);
  }
  for (const name of ["generateUserContent", "adjustMessage", "replaceMessage", "closingRoundNote", "lastRoundNote", "deliverNudge"] as const) {
    const changed = { ...rules, [name]: (...args: any[]) => (rules[name] as any)(...args) + "." };
    assert.notStrictEqual(promptHash(changed), hash, name);
  }
  for (const name of ["systemFor", "replaceSystemFor"] as const) {
    for (const mode of ["mix", "jam"]) {
      const changed = { ...rules, [name]: (m: "mix" | "jam") => rules[name](m) + (m === mode ? "." : "") };
      assert.notStrictEqual(promptHash(changed), hash, `${name} ${mode}`);
    }
  }
});

// --- the old scripts, and the command itself ----------------------------------------------

const node = (args: string[], env: Record<string, string> = {}) =>
  spawnSync(process.execPath, args, { encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env } });

test("fit.ts, judge.ts, aggregate.ts and grade.ts read a new run", async (t) => {
  const root = tmp(t);
  const dir = path.join(root, "runs", "r1");
  fs.mkdirSync(dir, { recursive: true });
  const { deps } = fakes([says(deliver()), new Error("boom")]);
  await go(dir, [{ ...fresh, era: { from: 1960, to: 1969 }, trap: "a trap" }, { ...fresh, id: "lost" }], deps);

  const fit = node([path.join(import.meta.dirname, "..", "fit.ts"), dir, "--offline"]);
  assert.strictEqual(fit.status, 0, fit.stderr);
  const rows = readJson(path.join(dir, "fit.json")).rows;
  assert.deepStrictEqual([rows.length, rows[0].spotifyYear, rows[0].trap], [8, 1961, true]);

  // a verdict per note, as judge.ts writes it
  const [entry] = readJson(path.join(dir, "cards.json"));
  const verdicts = [{
    id: entry.id,
    notes: entry.card.tracks.map((row: any, index: number) => ({
      index, resolved: row.resolved, classification: "specific-checkable", verification: "true",
    })),
  }];
  assert.ok(doneIds(verdicts).has("rain"));
  writeJson(path.join(dir, "verdicts.json"), verdicts);
  const summary = aggregateRun(dir);
  assert.deepStrictEqual(
    [summary.cards.prompts, summary.cards.generated, summary.cards.generateErrors, summary.headline.resolutionRate],
    [2, 1, 1, 1]
  );
  assert.strictEqual(gradeRuns([dir], path.join(root, "grades")).ok, true);
});

test("importing generate.ts runs nothing and loads no server code or keys", () => {
  // spotify.ts listens for SIGINT as soon as it is loaded
  const script =
    `process.argv.push("--nonsense"); await import(${JSON.stringify(GENERATE)});` +
    `console.log(process.listenerCount("SIGINT"), process.env.ANTHROPIC_API_KEY)`;
  const got = node(["--input-type=module", "-e", script]);
  assert.deepStrictEqual([got.status, got.stdout.trim()], [0, "0 undefined"], got.stderr);
});

test("a dead Spotify login is found before anything is paid for or written", () => {
  const before = fs.readdirSync(RUNS_DIR);
  // every request is refused and listed: nothing here can reach the network
  const stub =
    `globalThis.fetch = async (url) => { console.log("FETCH " + new URL(String(url?.url ?? url)).host);` +
    ` return new Response("invalid_grant", { status: 401 }); };`;
  const got = node(["--import", `data:text/javascript,${encodeURIComponent(stub)}`, GENERATE, "--limit", "1"], {
    ANTHROPIC_API_KEY: "test", LANGSMITH_TRACING: "false", LANGCHAIN_TRACING: "",
    SPOTIFY_CLIENT_ID: "test", SPOTIFY_CLIENT_SECRET: "test", SPOTIFY_REFRESH_TOKEN: "test",
  });
  assert.strictEqual(got.status, 1);
  assert.match(got.stderr, /Spotify did not accept the login/);
  const hosts = got.stdout.split("\n").filter((l) => l.startsWith("FETCH "));
  assert.ok(hosts.length > 0 && hosts.every((h) => h.endsWith(".spotify.com")), got.stdout);
  assert.deepStrictEqual(fs.readdirSync(RUNS_DIR), before);
});

test("--resume reads the plan and the cards, and lists only what is missing", (t) => {
  const dir = tmp(t);
  const bare = node([GENERATE, "--resume", dir, "--dry-run"]);
  assert.strictEqual(bare.status, 1);
  assert.match(bare.stderr, /no plan\.json/);
  writePlan(dir, { trials: 2, cases: [fresh, warmer] });
  const card = startCard();
  writeJson(path.join(dir, "cards.json"), [
    { id: "rain", trial: 1, card }, { id: "rain-warmer", trial: 1, card }, { id: "rain", trial: 2, card },
    { id: "rain-warmer", trial: 2, action: "refine", error: "terminated" },
  ]);
  const got = node([GENERATE, "--resume", dir, "--dry-run"]);
  assert.strictEqual(got.status, 0, got.stderr);
  assert.strictEqual(got.stdout.split("\n")[0], "  rain-warmer · trial 2 · refine of rain (made again first)");
  assert.match(got.stdout, /2 runs, at most 60 live/);
  assert.match(got.stdout, /about \$0\.16/, "the original made again is paid for too");
  assert.match(got.stdout, /single-trial/);
});

test("--only __none__ loads everything and stops; --dry-run lists the runs without keys", () => {
  const before = fs.readdirSync(RUNS_DIR);
  const none = node([GENERATE, "--only", "__none__"], { LANGSMITH_TRACING: "false" });
  assert.strictEqual(none.status, 1);
  assert.match(none.stderr, /no prompts selected/);

  const dry = node([GENERATE, "--limit", "2", "--trials", "3", "--dry-run"]);
  assert.strictEqual(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /app-fastest-rap/);
  assert.match(dry.stdout, /6 runs, at most 100 live Spotify searches/);
  assert.match(dry.stdout, /about \$0\.48/);
  assert.match(dry.stdout, /single-trial/);
  const low = node([GENERATE, "--limit", "1", "--max-searches", "20", "--dry-run"]);
  assert.strictEqual(low.status, 1);
  assert.match(low.stderr, /at least 30/);
  assert.deepStrictEqual(fs.readdirSync(RUNS_DIR), before);
});
