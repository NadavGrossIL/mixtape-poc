// What generate.ts does, without its keys: pick the cases, plan the runs, make
// each one the way the app does, and save everything it used. The curator,
// Spotify and the clock are handed in, so the tests run it offline.
//
// Only types and pure helpers are imported from server/: the curator and
// spotify.ts read the environment as they load, and generate.ts must fill it
// first.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { errorMessage, errorStatus, isQuotaError } from "../server/errors.ts";
import { classifyUpstream } from "../server/outage.ts";
import { makeSearchBudget } from "../server/searchBudget.ts";
import type { SearchBudget } from "../server/searchBudget.ts";
import type { AdjustDiff } from "../server/curator.ts";
import type { ResolveTracks } from "../server/sharedRun.ts";
import type { WireCard } from "../server/wire.ts";
import type { Case, Evidence, RunInfo, SavedCard, SavedEntry, SavedSearch, SavedTrack, SearchRow } from "./graders/types.ts";
import { readJson, writeJson } from "./util.ts";

type Curator = typeof import("../server/lc/curator-lc.ts");
type Rules = typeof import("../server/curator.ts");
type Shared = typeof import("../server/sharedRun.ts");
type Generated = Awaited<ReturnType<Curator["generateCard"]>>;

const DEFAULT_MAX_SEARCHES = 100;
// What the 21 live runs of 2026-12-16 took: their tokens at list price, before
// the curator used the prompt cache. An estimate, not a bill, and those runs are
// not in git.
const USD_PER_RUN = 0.08;
const DELAY_MS = 1500;
// The curator continues a thread only for the visitor who made the card.
const OWNER = "evals";

// --- flags ------------------------------------------------------------------------

type Flags = {
  prompts?: string; // a case file beside generate.ts
  cases?: string[]; // files in evals/cases/, without .json
  only?: string[];
  limit?: number;
  trials: number;
  maxSearches: number;
  resume?: string;
  dryRun: boolean;
};

// Strict on purpose: a typo in a limit must not become a bigger bill.
function parseFlags(argv: string[]): Flags {
  const { values } = parseArgs({
    args: argv,
    options: {
      prompts: { type: "string" },
      cases: { type: "string" },
      only: { type: "string" },
      limit: { type: "string" },
      trials: { type: "string" },
      "max-searches": { type: "string" },
      resume: { type: "string" },
      "dry-run": { type: "boolean" },
    },
  });
  // An unset shell variable gives "", which would read as "not asked for".
  for (const [name, value] of Object.entries(values)) {
    if (typeof value === "string" && !value.replace(/[\s,]/g, "")) throw new Error(`--${name} needs a value`);
  }
  const whole = (name: "limit" | "trials" | "max-searches", least: number): number | undefined => {
    const text = values[name];
    if (text === undefined) return undefined;
    const value = Number(text);
    if (!Number.isInteger(value) || value < least) throw new Error(`--${name} must be a whole number, at least ${least}`);
    return value;
  };
  const list = (text?: string) => text?.split(",").map((s) => s.trim()).filter(Boolean);
  if (values.cases !== undefined && values.prompts !== undefined) throw new Error("Use --cases or --prompts, not both");
  if (values.resume !== undefined) {
    const extra = (["prompts", "cases", "only", "limit", "trials"] as const).find((name) => values[name] !== undefined);
    if (extra) throw new Error(`--resume finishes the run as it was planned; drop --${extra}`);
  }
  return {
    cases: list(values.cases),
    // A bare file name only, never a path out of evals/.
    prompts: values.cases === undefined ? path.basename(values.prompts ?? "prompts.json") : undefined,
    only: list(values.only),
    limit: whole("limit", 1),
    trials: whole("trials", 1) ?? 1,
    maxSearches: whole("max-searches", 1) ?? DEFAULT_MAX_SEARCHES,
    resume: values.resume,
    dryRun: values["dry-run"] ?? false,
  };
}

// --- cases --------------------------------------------------------------------------

// `pool` is where an edit's original may be found: every file in evals/cases/,
// also the ones not asked for.
function loadCases(
  flags: Flags,
  { evalsDir, casesDir }: { evalsDir: string; casesDir: string }
): { selected: Case[]; pool: Case[] } {
  // The old case files have no `must`.
  const read = (file: string): Case[] => readJson(file).map((c: Case) => ({ ...c, must: c.must ?? "" }));
  let selected: Case[];
  let pool: Case[];
  if (flags.cases) {
    const files = fs.existsSync(casesDir) ? fs.readdirSync(casesDir).filter((f) => f.endsWith(".json")) : [];
    const byName = new Map(files.map((f) => [path.basename(f, ".json"), read(path.join(casesDir, f))]));
    selected = flags.cases.flatMap((name) => {
      const cases = byName.get(path.basename(name, ".json"));
      if (!cases) throw new Error(`No case file "${name}" in ${casesDir}`);
      return cases;
    });
    pool = [...byName.values()].flat();
  } else {
    selected = pool = read(path.join(evalsDir, flags.prompts!));
  }
  if (flags.only) selected = selected.filter((c) => flags.only!.includes(c.id));
  if (flags.limit) selected = selected.slice(0, flags.limit);
  return { selected, pool };
}

function checkCase(c: Case) {
  const wrong = (why: string) => {
    throw new Error(`Case "${c.id}": ${why}`);
  };
  if (!c.id || typeof c.prompt !== "string" || !c.prompt.trim()) wrong("needs an id and a prompt");
  const action = c.action ?? "new";
  if (action === "new") return;
  if (Boolean(c.start) === Boolean(c.after)) wrong("an edit needs either start or after");
  if (c.start && !/^[\w-]+$/.test(c.start)) wrong("start must be a bare file name, without .json");
  if (action === "refine" && !c.adjustment?.trim()) wrong("a refine needs an adjustment");
  if (action === "replace" && !(Number.isInteger(c.position) && c.position! >= 0 && c.position! < 8)) {
    wrong("a replace needs a position from 0 to 7");
  }
}

// The cases to run, checked, with each edit's original right before it: an edit
// of a card needs that card, whatever --only or --limit said. Right before, so
// a run that stops early seldom parts the two and pays for the original twice.
function expandCases(selected: Case[], pool: Case[]): Case[] {
  const ids = selected.map((c) => c.id);
  const twice = ids.find((id, i) => ids.indexOf(id) !== i);
  if (twice) throw new Error(`Case "${twice}" is there twice`);
  const out = new Map<string, Case>();
  selected.forEach(checkCase);
  const add = (c: Case) => {
    out.set(c.id, c);
    for (const edit of selected) if (edit.after === c.id) out.set(edit.id, edit);
  };
  for (const c of selected) {
    if (out.has(c.id)) continue;
    if (c.after) {
      const found = [...new Set([...selected, ...pool])].filter((o) => o.id === c.after);
      const original = found[0];
      if (!original || (original.action ?? "new") !== "new") throw new Error(`Case "${c.id}": no new-card case "${c.after}" to edit`);
      checkCase(original);
      add(original);
    } else add(c);
  }
  return [...out.values()];
}

// --- plan ---------------------------------------------------------------------------

// `remake`: the edit needs its original's conversation, and that one is gone
// (another process made it) or used (an earlier refine is in it by now). So
// the original is made again, for this edit only.
type Step = { case: Case; trial: number; remake: boolean };

const keyOf = (id: string, trial: number | undefined) => `${id}#${trial ?? 1}`;
const finished = (e: SavedEntry | undefined) => Boolean(e?.card && !e.error);

// A whole trial at a time, so a run that stops early has whole trials.
function planSteps(cases: Case[], trials: number, saved: SavedEntry[]): Step[] {
  const done = new Set(saved.filter(finished).map((e) => keyOf(e.id, e.trial)));
  const threads = new Set<string>(); // originals whose conversation nobody has continued yet
  const steps: Step[] = [];
  for (let trial = 1; trial <= trials; trial++) {
    for (const c of cases) {
      if (done.has(keyOf(c.id, trial))) continue;
      let remake = false;
      if ((c.action ?? "new") === "new") threads.add(keyOf(c.id, trial));
      // a replace never uses the card's conversation, so the saved card will do
      else if (c.action === "refine" && c.after) remake = !threads.delete(keyOf(c.after, trial));
      steps.push({ case: c, trial, remake });
    }
  }
  return steps;
}

const runsOf = (step: Step) => (step.remake ? 2 : 1);
const runsIn = (steps: Step[]) => steps.reduce((sum, s) => sum + runsOf(s), 0);

// `perRun` is the app's REQUEST_SEARCH_BUDGET.
function describePlan(steps: Step[], { trials, maxSearches, perRun }: { trials: number; maxSearches: number; perRun: number }): string {
  const runs = runsIn(steps);
  const most = Math.min(runs * perRun, maxSearches);
  const lines = [
    `${runs} run${runs === 1 ? "" : "s"}, at most ${most} live Spotify searches (--max-searches ${maxSearches})`,
    `about $${(runs * USD_PER_RUN).toFixed(2)} for the model, at $${USD_PER_RUN} a run: an estimate, not a bill`,
  ];
  if (runs * perRun > maxSearches) {
    lines.push(`may stop before the end: one run can take ${perRun}. --resume continues it`);
  }
  if (trials > 1) {
    lines.push(
      "more than one trial: judge.ts, aggregate.ts, grounding.ts and fit.ts tell cards apart by case only, " +
        "so they read single-trial runs only. Don't use them on this one"
    );
  }
  return lines.join("\n");
}

function listSteps(steps: Step[]): string {
  return steps
    .map(({ case: c, trial, remake }) => {
      const on = c.start ? ` of ${c.start}` : c.after ? ` of ${c.after}${remake ? " (made again first)" : ""}` : "";
      return `  ${c.id} · trial ${trial} · ${c.action ?? "new"}${on}`;
    })
    .join("\n");
}

// --- what was running -----------------------------------------------------------------

// The fixed words the model is sent, in both modes: prompts, tools, the
// messages around a request, and the notes that press for a delivery. Not in
// it: what a tool answers, and what those notes call a replace's one song.
type Sent = Pick<Rules, "systemFor" | "replaceSystemFor" | "SEARCH_TOOL" | "CURATOR_TOOL" | "REPLACE_TOOL" | "generateUserContent"> &
  Pick<typeof import("../server/lc/modelCall.ts"), "closingRoundNote" | "lastRoundNote" | "deliverNudge"> & {
    adjustMessage: typeof import("../server/lc/cardDiff.ts").adjustMessage;
    replaceMessage: typeof import("../server/lc/replaceSong.ts").replaceMessage;
  };

// The messages are written around the request, so each is hashed as written
// for one made-up card: only a change of our own words moves the hash.
function promptHash(rules: Sent): string {
  const modes = ["mix", "jam"] as const;
  const card = { title: "T", vibe: "V", accent: "ember", prompt: "P", tracks: [{ artist: "A", title: "S", note: "N", resolved: true }] };
  const sent = [
    ...modes.map((mode) => rules.systemFor(mode)),
    ...modes.map((mode) => rules.replaceSystemFor(mode)),
    rules.SEARCH_TOOL,
    rules.CURATOR_TOOL,
    rules.REPLACE_TOOL,
    rules.generateUserContent("P"),
    rules.adjustMessage(card, "R"),
    rules.replaceMessage(card, 0),
    rules.closingRoundNote("T"),
    rules.lastRoundNote("T"),
    rules.deliverNudge("T"),
  ];
  return createHash("sha256").update(JSON.stringify(sent)).digest("hex");
}

type Running = Omit<RunInfo, "trials" | "stopped">;

// Half a run by one curator and half by another would be a score of neither.
function resumeProblem(run: RunInfo, now: Running): string | null {
  if (run.model !== now.model) return `it ran on model ${run.model}, this is ${now.model}`;
  if (run.promptHash !== now.promptHash) return "the prompt, a tool definition or a note to the model changed since";
  return null;
}

// --- one run ----------------------------------------------------------------------------

type Deps = Pick<Curator, "generateCard" | "adjustCard" | "replaceTrack"> &
  Pick<Shared, "mergeAdjust" | "resolveChanges" | "REQUEST_SEARCH_BUDGET"> & {
    // The adjust route's own check of the card it is sent.
    parseCard: (card: unknown) => WireCard;
    resolveTracks: ResolveTracks;
    // The release date behind a ref, as the curator was shown it.
    releaseDate: (ref: string | undefined) => string | null;
    // Tests only: a scripted model and a stand-in search.
    seams: Pick<NonNullable<Parameters<Curator["generateCard"]>[1]>, "model" | "search">;
    sleep: (ms: number) => Promise<void>;
    log: (line: string) => void;
  };

type RunOpts = NonNullable<Parameters<Curator["replaceTrack"]>[2]>;

// Watches one run and keeps what it used, however it ends.
function makeRecorder(budget: SearchBudget, thread: NonNullable<Evidence["thread"]>, original?: Evidence) {
  const searches = new Map<number, SavedSearch>();
  const attempts: Evidence["attempts"] = [];
  const totals = { rounds: 0, tokensIn: 0, tokensOut: 0, remembered: false };
  const started = Date.now();
  const watch: RunOpts = {
    // "failed" until an answer comes: a run cut off mid-search never hears one,
    // and such a search has no callMs.
    onSearch: (query, id) => void searches.set(id, { id, query, outcome: "failed", cached: false, rows: [] }),
    onSearched: (id, { outcome, cached, ...answer }, timing) => {
      const found = "found" in answer && Array.isArray(answer.found) ? (answer.found as SearchRow[]) : [];
      searches.set(id, { id, query: searches.get(id)?.query ?? "", outcome, cached, ...timing, rows: found });
    },
    onCommit: (attempt, gap) => void attempts.push({ attempt, gap }),
    onEnd: (t) => void Object.assign(totals, t),
  };
  return {
    watch,
    remembered: () => totals.remembered,
    evidence: (): Evidence => ({
      searches: [...searches.values()],
      attempts: [...attempts],
      rounds: totals.rounds,
      tokens: { in: totals.tokensIn, out: totals.tokensOut },
      ms: Date.now() - started, // the whole wait: the curator and the matching
      spotifySearches: budget.spent(),
      thread: thread === "new" ? "new" : totals.remembered ? "continued" : "fresh",
      ...(original ? { original } : {}),
    }),
  };
}

type Outcome = Pick<SavedEntry, "card" | "before" | "changed" | "evidence" | "error" | "errorClass" | "unmerged"> & {
  stop?: string; // why the runs after this one should not start
};

const failed = (err: unknown): Outcome => ({
  error: errorMessage(err),
  // "terminated" alone doesn't say which layer gave up; the class does
  errorClass: (err as object | null)?.constructor?.name ?? typeof err,
  stop: stopReason(err) ?? undefined,
});

// Why no later run can do better, or null when only this one failed.
function stopReason(err: unknown): string | null {
  if (isQuotaError(err)) return "Spotify's daily quota is used up";
  const anthropic = (err as { fromAnthropic?: unknown } | null)?.fromAnthropic === true;
  if (classifyUpstream(err, anthropic).persistent) return "Anthropic refused the key, the account can't pay, or the model is gone";
  if (!anthropic && errorStatus(err) === 401) return "Spotify refused the login";
  return null;
}

// A refused login ends the run by itself (a 401, above). When Spotify is down the
// curator goes on without it, its songs from memory, and that says nothing about
// what a visitor gets on another day. A search that was never answered (no callMs)
// says nothing about Spotify: the run was cut off.
const NO_ANSWER = "Spotify answered none of the run's searches. Is it down?";
function spotifyIsDead({ evidence }: Outcome): boolean {
  const sent = evidence?.searches.filter((s) => !s.cached && s.callMs !== undefined) ?? [];
  return sent.length > 0 && sent.every((s) => s.outcome === "failed");
}

// The release date each new row was shown with: the search cache forgets a
// record after a week, so the file must carry it. A row the edit didn't touch
// keeps its own.
const dated = (tracks: SavedTrack[], deps: Deps, kept: Map<number, SavedTrack> = new Map()): SavedTrack[] =>
  tracks.map((t, i) => ({ ...t, shownReleaseDate: kept.get(i)?.shownReleaseDate ?? deps.releaseDate(t.ref) }));

async function runNew(c: Case, deps: Deps, budget: SearchBudget): Promise<Outcome> {
  const { watch, evidence } = makeRecorder(budget, "new");
  // The card as the generate route finishes it: edits read both fields.
  const finish = (made: Generated, tracks: SavedTrack[]): SavedCard => ({
    ...made,
    tracks: dated(tracks, deps),
    prompt: c.prompt,
    ...(c.mode === "jam" ? { mode: "jam" } : {}),
  });
  const unmatched = (made: Generated) => finish(made, made.tracks.map((t) => ({ ...t, resolved: null })));
  let made: Generated | undefined;
  try {
    made = await deps.generateCard(c.prompt, {
      ...deps.seams, ...watch, budget, owner: OWNER, ...(c.mode ? { mode: c.mode } : {}),
    });
    const tracks = await deps.resolveTracks(made.tracks, 3, undefined, undefined, budget);
    return { card: finish(made, tracks), evidence: evidence() };
  } catch (err) {
    // A card the curator did deliver is kept, though the visitor would not
    // have got it. Its error makes --resume try again.
    return { ...failed(err), ...(made ? { card: unmatched(made) } : {}), evidence: evidence() };
  }
}

async function runEdit(c: Case, before: SavedCard, deps: Deps, budget: SearchBudget, original?: Evidence): Promise<Outcome> {
  const { watch, evidence, remembered } = makeRecorder(budget, "fresh", original);
  let diff: AdjustDiff | undefined;
  try {
    const card = deps.parseCard(before);
    const opts = { ...deps.seams, ...watch, budget };
    const position = c.action === "replace" ? c.position! : null;
    diff =
      position === null
        ? await deps.adjustCard(card, c.adjustment!, { ...opts, owner: OWNER })
        : await deps.replaceTrack(card, position, opts);
    const resolved = await deps.resolveChanges(diff, deps.resolveTracks, { budget });
    const merged = deps.mergeAdjust(card, diff, position, resolved);
    const changed = diff.changes.map((ch) => ch.index);
    const kept = new Map(before.tracks.map((t, i) => [i, t] as const).filter(([i]) => !changed.includes(i)));
    const done = { before, changed, card: { ...merged, tracks: dated(merged.tracks, deps, kept) }, evidence: evidence() };
    // It would pass for a test of the conversation, and be one of nothing.
    if (position === null && c.after && !remembered()) return { ...done, ...failed(new Error("the card's thread was gone")) };
    return done;
  } catch (err) {
    // what the curator did deliver, and was paid for
    return { ...failed(err), before, ...(diff ? { unmerged: diff } : {}), evidence: evidence() };
  }
}

// --- the whole invocation -----------------------------------------------------------------

// Written whole, then renamed: a crash halfway must not cost the paid cards.
function save(file: string, data: unknown) {
  writeJson(`${file}.tmp`, data);
  fs.renameSync(`${file}.tmp`, file);
}

const RUN_FILES = { cards: "cards.json", run: "run.json", plan: "plan.json" };

// What --resume finishes: the cases as they were, not as the files are by then.
type Plan = { trials: number; cases: Case[] };
const writePlan = (runDir: string, plan: Plan) => writeJson(path.join(runDir, RUN_FILES.plan), plan);
function readPlan(runDir: string): Plan & { saved: SavedEntry[] } {
  const file = path.join(runDir, RUN_FILES.plan);
  if (!fs.existsSync(file)) throw new Error(`${runDir} has no ${RUN_FILES.plan}, so there is nothing to resume from`);
  const cards = path.join(runDir, RUN_FILES.cards);
  return { ...(readJson(file) as Plan), saved: fs.existsSync(cards) ? readJson(cards) : [] };
}

type Retried = NonNullable<SavedEntry["retried"]>;

// The failed runs a new entry must carry on: those the old one carried, then
// the old one itself. Without evidence it never ran (its original had no card).
// `before` goes along: an original made again for an edit is saved only there.
function retriedWith({ retried = [], ...old }: Partial<SavedEntry>): Retried {
  const { card, before, unmerged, evidence, error, errorClass } = old;
  if (!evidence) return retried;
  const run = {
    error, errorClass, evidence,
    ...(card ? { card } : {}), ...(before ? { before } : {}), ...(unmerged ? { unmerged } : {}),
  };
  return [...retried, run];
}

// Runs what `runDir` doesn't have yet, and saves after every run.
async function runCases({ runDir, cases, trials, startCards, maxSearches, info, deps }: {
  runDir: string;
  cases: Case[]; // from expandCases
  trials: number;
  startCards: Record<string, SavedCard>; // evals/fixtures/cards/, by name
  maxSearches: number; // live searches for this whole call
  info: Running;
  deps: Deps;
}): Promise<{ stopped?: string; searches: number; cards: number; entries: number }> {
  const cardsPath = path.join(runDir, RUN_FILES.cards);
  const entries: SavedEntry[] = fs.existsSync(cardsPath) ? readJson(cardsPath) : [];
  const steps = planSteps(cases, trials, entries);
  const saveInfo = (stopped?: string) =>
    save(path.join(runDir, RUN_FILES.run), { ...info, trials, ...(stopped ? { stopped } : {}) } satisfies RunInfo);
  saveInfo();
  save(cardsPath, entries);

  let searches = 0;
  let stopped: string | undefined;
  const run = async (start: (budget: SearchBudget) => Promise<Outcome>): Promise<Outcome> => {
    const budget = makeSearchBudget(deps.REQUEST_SEARCH_BUDGET);
    const outcome = await start(budget);
    searches += budget.spent();
    if (!spotifyIsDead(outcome)) return outcome;
    // a failure of its own stays the one on record
    const own = outcome.error ? {} : { error: NO_ANSWER, errorClass: "Error" };
    return { ...outcome, ...own, stop: outcome.stop ?? NO_ANSWER };
  };
  const entryOf = (id: string, trial: number) => entries.find((e) => keyOf(e.id, e.trial) === keyOf(id, trial));

  const runStep = async ({ case: c, trial, remake }: Step): Promise<Outcome> => {
    if ((c.action ?? "new") === "new") return run((budget) => runNew(c, deps, budget));
    if (c.start) {
      const { threadId: _, ...card } = startCards[c.start]!;
      // as on a new card: only a jam card carries a mode
      const mode = (c.mode ?? card.mode) === "jam" ? "jam" : undefined;
      const before: SavedCard = { ...card, prompt: c.prompt, mode };
      return run((budget) => runEdit(c, before, deps, budget));
    }
    const original: Outcome | undefined = remake
      ? await run((budget) => runNew(cases.find((o) => o.id === c.after)!, deps, budget))
      : entryOf(c.after!, trial);
    if (!original?.card || original.error) {
      // An original made again is a run of that case, and is saved nowhere
      // else: it goes with the case's other failed runs.
      if (remake) {
        const kept = entryOf(c.after!, trial)!;
        kept.retried = retriedWith({ ...original, retried: kept.retried });
      }
      const why = `"${c.after}" has no card to edit${original?.error ? `: ${original.error}` : ""}`;
      return { ...failed(new Error(why)), stop: original?.stop };
    }
    if (remake) await deps.sleep(DELAY_MS);
    return run((budget) => runEdit(c, original.card!, deps, budget, original.evidence));
  };

  for (const [i, step] of steps.entries()) {
    const { case: c, trial } = step;
    if (searches + runsOf(step) * deps.REQUEST_SEARCH_BUDGET > maxSearches) {
      stopped = `search cap: ${searches} of ${maxSearches} live searches spent, and the next run may need ${runsOf(step) * deps.REQUEST_SEARCH_BUDGET}`;
      break;
    }
    if (i) await deps.sleep(DELAY_MS);
    deps.log(`\n[generate] ${i + 1}/${steps.length} (${c.id}, trial ${trial}): "${c.adjustment ?? c.prompt}"`);
    const { stop, ...outcome } = await runStep(step);
    const at = entries.findIndex((e) => keyOf(e.id, e.trial) === keyOf(c.id, trial));
    const retried = at === -1 ? [] : retriedWith(entries[at]!);
    const entry: SavedEntry = {
      id: c.id,
      trial,
      action: c.action ?? "new",
      category: c.category,
      prompt: c.prompt,
      ...(c.mode ? { mode: c.mode } : {}),
      // on the entry too: fit.ts reads them there
      ...(c.era ? { era: c.era } : {}),
      ...(c.trap !== undefined ? { trap: c.trap } : {}),
      case: c,
      ...outcome,
      ...(retried.length ? { retried } : {}),
    };
    if (at === -1) entries.push(entry);
    else entries[at] = entry;
    save(cardsPath, entries);
    deps.log(
      entry.error
        ? `[generate] ✗ ${c.id}: ${entry.error}`
        : `[generate]   "${entry.card!.title}", ${entry.evidence!.spotifySearches} live searches, ${searches} so far`
    );
    stopped = stop;
    if (stopped) break;
  }
  if (stopped) saveInfo(stopped);
  return { stopped, searches, cards: entries.filter(finished).length, entries: entries.length };
}

export {
  parseFlags, loadCases, expandCases, planSteps, runsIn, describePlan, listSteps, promptHash, resumeProblem, runCases,
  readPlan, writePlan, RUN_FILES,
};
export type { Deps, Flags, Running, Step };
