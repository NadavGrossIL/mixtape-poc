// Eval step 1: run cases through the real curator and the real Spotify match,
// and save the cards with everything the runs used, so graders written later
// can read them without paying again. COSTS MONEY and Spotify quota.
//
// Usage:
//   node evals/generate.ts                              # prompts.json, all of it
//   node evals/generate.ts --limit 2                    # pilot: the first N cases
//   node evals/generate.ts --only id1,id2               # these cases
//   node evals/generate.ts --prompts fit-prompts.json   # another file beside this one
//   node evals/generate.ts --cases new,edits            # files in evals/cases/
//   node evals/generate.ts --trials 3                   # every case three times
//   node evals/generate.ts --max-searches 60            # live searches, all runs together (100)
//   node evals/generate.ts --resume evals/runs/<run>    # only what failed or is missing
//   node evals/generate.ts ... --dry-run                # list the runs; needs no keys, costs nothing
//
// Writes evals/runs/<timestamp>/: cards.json (SavedEntry[], after every run),
// run.json (RunInfo: what was running) and plan.json (what --resume finishes).
// Exit 1 when it stopped early or has no card at all.
//
// The work is in generate-lib.ts. Keys are loaded in main() only, before any
// server module: those read the environment as they load.

import { execFileSync } from "node:child_process";
import path from "node:path";
import {
  describePlan, expandCases, listSteps, loadCases, parseFlags, planSteps, promptHash, resumeProblem, runCases,
  readPlan, writePlan, RUN_FILES,
} from "./generate-lib.ts";
import type { Deps, Running } from "./generate-lib.ts";
import type { Case, SavedCard, SavedEntry } from "./graders/types.ts";
import { REPO_ROOT, loadServerEnv, newRunDir, readJson, resolveRunDir, sleep } from "./util.ts";

const HERE = import.meta.dirname;

function git(...args: string[]): string {
  // no optional locks: only looking, whatever else git is doing here
  return execFileSync("git", ["--no-optional-locks", ...args], { cwd: REPO_ROOT, encoding: "utf8" }).trim();
}

// Starting cards are read and checked before the first run is paid for.
function readStartCards(cases: Case[], parseCard: Deps["parseCard"]): Record<string, SavedCard> {
  const cards: Record<string, SavedCard> = {};
  for (const c of cases) {
    if (!c.start) continue;
    const file = path.join(HERE, "fixtures", "cards", `${c.start}.json`);
    try {
      const card: SavedCard = readJson(file);
      const { tracks } = parseCard(card);
      if (tracks.length !== 8) throw new Error(`it has ${tracks.length} tracks, not 8`);
      cards[c.start] = card;
    } catch (err) {
      throw new Error(`Case "${c.id}": can't start from ${file}: ${err instanceof Error ? err.message : err}`);
    }
  }
  return cards;
}

async function main() {
  const flags = parseFlags(process.argv.slice(2));
  const resumed = flags.resume ? resolveRunDir([flags.resume]) : null;
  let cases: Case[];
  let trials = flags.trials;
  let saved: SavedEntry[] = [];
  if (resumed) ({ cases, trials, saved } = readPlan(resumed));
  else {
    const { selected, pool } = loadCases(flags, { evalsDir: HERE, casesDir: path.join(HERE, "cases") });
    cases = expandCases(selected, pool);
  }
  const steps = planSteps(cases, trials, saved);
  const plan = (perRun: number) => describePlan(steps, { trials, maxSearches: flags.maxSearches, perRun });

  loadServerEnv();
  const { adjustMessage } = await import("../server/lc/cardDiff.ts");
  const { replaceMessage } = await import("../server/lc/replaceSong.ts");
  const rules = { ...(await import("../server/curator.ts")), adjustMessage, replaceMessage };
  const curator = await import("../server/lc/curator-lc.ts");
  const shared = await import("../server/sharedRun.ts");
  const spotify = await import("../server/spotify.ts");
  const { WireCardSchema } = await import("../server/wire.ts");
  const perRun = shared.REQUEST_SEARCH_BUDGET;

  // After the imports on purpose: `--only __none__` is the free check that
  // all of this still loads.
  if (!cases.length) throw new Error("no prompts selected");
  if (!steps.length) {
    console.log(`[generate] nothing left to do in ${resumed}`);
    return;
  }
  if (flags.maxSearches < perRun) throw new Error(`--max-searches must be at least ${perRun}: one run may use that many`);
  const parseCard: Deps["parseCard"] = (card) => WireCardSchema.parse(card);
  const startCards = readStartCards(cases, parseCard);
  if (flags.dryRun) {
    console.log(listSteps(steps));
    console.log(plan(perRun));
    return;
  }
  if (!rules.anthropicConfigured()) throw new Error("ANTHROPIC_API_KEY missing — check server/.env");
  // Without Spotify the curator picks from memory, which no visitor ever gets.
  if (!spotify.credentialsConfigured() || !spotify.isLoggedIn()) throw new Error("Spotify not configured/logged in: nothing to search");

  const now: Running = {
    startedAt: new Date().toISOString(),
    commit: git("rev-parse", "HEAD"),
    // what the runs and grades folders hold doesn't change what runs
    dirty: git("status", "--porcelain", "--", "server", "evals", ":(exclude)evals/runs", ":(exclude)evals/grades") !== "",
    model: process.env.LC_MODEL || rules.MODEL, // curator-lc.ts's own rule
    promptHash: promptHash(rules),
  };
  let info = now;
  if (resumed) {
    const { trials: _trials, stopped: _stopped, ...before } = readJson(path.join(resumed, RUN_FILES.run));
    const problem = resumeProblem({ ...before, trials }, now);
    if (problem) throw new Error(`can't finish ${resumed}: ${problem}`);
    if (before.commit !== now.commit) console.warn(`[generate] started on commit ${before.commit}, going on with ${now.commit}`);
    // two commits in one run: the first one no longer tells the whole story
    info = { ...before, dirty: before.dirty || now.dirty || before.commit !== now.commit };
  }

  // Asks Spotify who we are: no search, so no search quota. A login that died
  // shows up nowhere else until runs have been paid for.
  if (!(await spotify.getOwnerId())) throw new Error("Spotify did not accept the login, or can't be reached. Nothing was run");

  const runDir = resumed ?? newRunDir();
  if (!resumed) writePlan(runDir, { trials, cases });
  console.log(`[generate] run dir: ${runDir}`);
  console.log(`[generate] model ${info.model}${info.dirty ? ", uncommitted changes" : ""}`);
  console.log(plan(perRun).replace(/^/gm, "[generate] "));

  const result = await runCases({
    runDir, cases, trials, startCards, maxSearches: flags.maxSearches, info,
    deps: {
      ...curator,
      ...shared,
      parseCard,
      resolveTracks: spotify.resolveTracks,
      releaseDate: (ref) => spotify.recallByRef(ref)?.album?.release_date ?? null,
      seams: {},
      sleep,
      log: console.log,
    },
  });
  console.log(`\n[generate] ${result.cards}/${cases.length * trials} cards, ${result.searches} live searches → ${runDir}`);
  if (result.stopped) {
    console.error(`[generate] stopped: ${result.stopped}`);
    console.error(`[generate] to continue: node evals/generate.ts --resume ${path.relative(REPO_ROOT, runDir)}`);
  }
  if (result.stopped || !result.cards) process.exitCode = 1;
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(`[generate] ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  });
}
