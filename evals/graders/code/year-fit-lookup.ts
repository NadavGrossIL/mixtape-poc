// Fetches what the year-fit grader needs and can't get itself: the earliest
// release MusicBrainz knows for each track. Free, about a second a track.
//
// Usage:
//   node evals/graders/code/year-fit-lookup.ts <run dir> [--out <grades dir>]
//   node evals/graders/code/year-fit-lookup.ts <run dir> --from-fit <fit.json> [--out <grades dir>]
//
// Writes <grades dir>/<run>/inputs/year-fit-lookups.json after every track, so
// a stopped run resumes where it was. Never writes to a runs folder.
// --from-fit stays offline: it copies an old fit.json's lookups, and its
// checker verdicts to year-fit-checks.json. Answers already there are kept.
//
// The files name the run's tracks and this repo is public: a run that is not
// in git needs --out pointing outside the repo.

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { RUNS_DIR, readJson, sleep, writeJson } from "../../util.ts";
import { arrived } from "./reliability.ts";
import { bareTitle, earliestYear, eraOf, trackKey } from "./year-fit.ts";
import type { Checks, Lookups } from "./year-fit.ts";
import type { SavedEntry, SavedTrack } from "../types.ts";

const GRADES_DIR = path.join(import.meta.dirname, "..", "..", "grades");
const USER_AGENT = "playlist-year-check/0.1"; // says nothing about who is asking
const WAIT_MS = 1100; // MusicBrainz allows one request a second
const TRIES = 3;
// fit.json holds verdicts but not who made them, so they are not human labels.
const UNKNOWN_CHECKER = "unknown (an old fit.json doesn't say who or what checked)";

// Tests hand in fakes, so they never go online or wait.
type Net = {
  fetch: (url: string, init?: { headers?: Record<string, string> }) => Promise<Response>;
  sleep: (ms: number) => Promise<void>;
};
const online: Net = { fetch, sleep };

const lucene = (s: string) => s.replace(/(["\\])/g, "\\$1");

async function askMusicBrainz(artist: string, title: string, net: Net): Promise<any[] | undefined> {
  const query = `recording:"${lucene(bareTitle(title))}" AND artist:"${lucene(artist)}"`;
  const url = `https://musicbrainz.org/ws/2/recording?fmt=json&limit=100&query=${encodeURIComponent(query)}`;
  let status = 0;
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const res = await net.fetch(url, { headers: { "User-Agent": USER_AGENT } });
    await net.sleep(WAIT_MS);
    if (res.ok) return (await res.json()).recordings;
    status = res.status;
    if (status !== 503 && status !== 429) break; // only "busy" is worth another try
  }
  throw new Error(`MusicBrainz answered ${status}`);
}

// null: asked, and not there. Throws when the question got no answer, so that
// a failed request is never saved as "not found".
async function lookupYear(artist: string, title: string, net: Net = online): Promise<number | null> {
  // The full credit first ("Tyler, The Creator" has a comma of its own), then
  // the lead artist alone ("Mark Ronson, Bruno Mars").
  const credits = new Set([artist, artist.split(",")[0]!.trim()].filter(Boolean));
  for (const credit of credits) {
    const year = earliestYear(await askMusicBrainz(credit, title, net), title);
    if (year !== null) return year;
  }
  return null;
}

// --- files --------------------------------------------------------------------------

function inputsDir(runDir: string, gradesDir: string): string {
  const run = path.resolve(runDir);
  const out = path.resolve(gradesDir);
  for (const runs of [RUNS_DIR, path.dirname(run)]) {
    if (out === runs || out.startsWith(runs + path.sep)) throw new Error(`Refusing to write into a runs folder: ${out}`);
  }
  return path.join(out, path.basename(run), "inputs");
}

const readOr = <T>(file: string, empty: T): T => (fs.existsSync(file) ? readJson(file) : empty);

function tracksOf(runDir: string): { key: string; oldKey: string; track: SavedTrack }[] {
  const entries: SavedEntry[] = readJson(path.join(runDir, "cards.json"));
  const tracks = entries
    .filter((e) => arrived(e) && eraOf(e))
    .flatMap((e) => e.card!.tracks.map((track, i) => ({ key: trackKey(e, i + 1), oldKey: `${e.id}#${i + 1}`, track })));
  if (!tracks.length) throw new Error(`no card in ${runDir} has an era`);
  return tracks;
}

async function lookUpRun(runDir: string, gradesDir: string, net: Net = online): Promise<{ asked: number; failed: number; kept: number }> {
  const dir = inputsDir(runDir, gradesDir);
  const file = path.join(dir, "year-fit-lookups.json");
  const tracks = tracksOf(runDir);
  const lookups = readOr<Lookups>(file, {});
  const todo = tracks.filter(({ key, track }) => lookups[key]?.artist !== track.artist || lookups[key]?.title !== track.title);
  fs.mkdirSync(dir, { recursive: true });
  let failed = 0;
  for (const { key, track: { artist, title } } of todo) {
    try {
      lookups[key] = { artist, title, year: await lookupYear(artist, title, net) };
      writeJson(file, lookups);
    } catch (err) {
      failed++;
      console.error(`[year-fit-lookup] ${key} ${artist} — ${title}: ${err instanceof Error ? err.message : err}`);
    }
  }
  return { asked: todo.length, failed, kept: tracks.length - todo.length };
}

// A null year in fit.json can also be a request that failed: the old script
// didn't tell them apart. Harmless, since null only ever means "unsettled".
function convertFit(runDir: string, gradesDir: string, fitFile: string): { lookups: number; checks: number } {
  const dir = inputsDir(runDir, gradesDir);
  const files = { lookups: path.join(dir, "year-fit-lookups.json"), checks: path.join(dir, "year-fit-checks.json") };
  const lookups = readOr<Lookups>(files.lookups, {});
  const checks = readOr<Checks>(files.checks, {});
  const added = { lookups: 0, checks: 0 };
  const tracks = new Map(tracksOf(runDir).map((t) => [t.oldKey, t]));
  for (const row of readJson(fitFile).rows) {
    const found = tracks.get(`${row.id}#${row.n}`);
    if (!found || found.track.artist !== row.artist || found.track.title !== row.title) {
      throw new Error(`${fitFile} is not from this run: ${row.id} #${row.n} is another song`);
    }
    if (!lookups[found.key]) {
      lookups[found.key] = { artist: row.artist, title: row.title, year: row.mbYear ?? null };
      added.lookups++;
    }
    if (row.decidedBy === "checker" && !checks[found.key]) {
      checks[found.key] = { artist: row.artist, title: row.title, verdict: row.verdict, fact: row.fact ?? null, source: row.source ?? null, by: UNKNOWN_CHECKER };
      added.checks++;
    }
  }
  fs.mkdirSync(dir, { recursive: true });
  writeJson(files.lookups, lookups);
  writeJson(files.checks, checks);
  return added;
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { out: { type: "string" }, "from-fit": { type: "string" } },
  });
  const [runDir, extra] = positionals;
  if (!runDir || extra) {
    console.error("Usage: node evals/graders/code/year-fit-lookup.ts <run dir> [--out <grades dir>] [--from-fit <fit.json>]");
    process.exit(1);
  }
  const out = values.out ?? GRADES_DIR;
  if (values["from-fit"]) {
    const added = convertFit(runDir, out, values["from-fit"]);
    console.log(`[year-fit-lookup] copied ${added.lookups} lookups and ${added.checks} checker verdicts`);
  } else {
    const { asked, failed, kept } = await lookUpRun(runDir, out);
    console.log(`[year-fit-lookup] asked ${asked}, already had ${kept}${failed ? `, ${failed} FAILED: run it again to retry them` : ""}`);
    if (failed) process.exitCode = 1;
  }
}

export { convertFit, lookUpRun, lookupYear };
