// Shared helpers for the eval scripts. Plain Node, no deps of its own —
// everything heavy (the Anthropic SDK) is borrowed from server/node_modules.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const REPO_ROOT = path.join(import.meta.dirname, "..");
const RUNS_DIR = path.join(import.meta.dirname, "runs");
const GRADES_DIR = path.join(import.meta.dirname, "grades");

// Minimal .env parser — the eval scripts sit outside server/, so importing
// "dotenv" by name wouldn't resolve. server/.env is tiny; parse it directly.
function loadServerEnv() {
  const envPath = path.join(REPO_ROOT, "server", ".env");
  let raw;
  try {
    raw = fs.readFileSync(envPath, "utf8");
  } catch {
    return;
  }
  for (const line of raw.split("\n")) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    const [, key, rawVal] = m;
    if (process.env[key!] !== undefined) continue;
    process.env[key!] = rawVal!.replace(/^["']|["']$/g, "");
  }
}

// The Anthropic SDK lives in server/node_modules — require it by path
// (createRequire: ESM has no require of its own).
const require = createRequire(import.meta.url);
function requireAnthropic(): any {
  return require(path.join(REPO_ROOT, "server", "node_modules", "@anthropic-ai/sdk"));
}

function newRunDir(): string {
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.join(RUNS_DIR, ts);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// Latest run dir, or an explicit one passed on the CLI.
function resolveRunDir(argv: string[]): string {
  const explicit = argv.find((a) => !a.startsWith("--"));
  if (explicit) {
    const dir = path.isAbsolute(explicit) ? explicit : path.join(REPO_ROOT, explicit);
    if (!fs.existsSync(dir)) throw new Error(`Run dir not found: ${dir}`);
    return dir;
  }
  const entries = fs.existsSync(RUNS_DIR) ? fs.readdirSync(RUNS_DIR).sort() : [];
  if (!entries.length) throw new Error("No runs found — run generate.ts first");
  return path.join(RUNS_DIR, entries[entries.length - 1]!);
}

// Ask git about a folder. A git hook sets GIT_DIR and more for everything it
// starts, and git then works on that repo instead: none of them is passed on.
function gitIn(root: string, ...args: string[]): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  // no optional locks: only looking, whatever else git is doing there
  return execFileSync("git", ["--no-optional-locks", ...args], { cwd: root, env, encoding: "utf8", stdio: "pipe" });
}

// Where a path really is, links followed. Its end may not exist yet.
function realPath(file: string): string {
  const full = path.resolve(file);
  return fs.existsSync(full) ? fs.realpathSync(full) : path.join(realPath(path.dirname(full)), path.basename(full));
}

// The runs whose cards are not in git. Grades quote the cards and this repo is
// public, so theirs must not land in it. When git can't answer, this throws:
// going on would be the leak.
function notInGit(runDirs: string[], root = REPO_ROOT): string[] {
  const files = new Set(gitIn(root, "ls-files", "-z", "--", "evals/runs").split("\0").map((file) => path.join(realPath(root), file)));
  return runDirs.filter((dir) => {
    const cards = realPath(path.join(dir, "cards.json"));
    return fs.existsSync(cards) && !files.has(cards); // no cards, nothing to give away
  });
}

// Where the grades of these runs go: evals/grades/, or the folder --out names.
function gradesDir(runDirs: string[], out: string | undefined, root = REPO_ROOT): string {
  if (out !== undefined) return out;
  const hidden = notInGit(runDirs, root);
  if (hidden.length) throw new Error(`Not in git: ${hidden.join(", ")}. This repo is public: pass --out with a folder outside it`);
  return GRADES_DIR;
}

// Runs are evidence: nothing is written among them.
function refuseRunsFolder(outDir: string, runDirs: string[]) {
  const out = realPath(outDir);
  for (const runs of [RUNS_DIR, ...runDirs.map((dir) => path.dirname(path.resolve(dir)))].map(realPath)) {
    if (out === runs || out.startsWith(runs + path.sep)) throw new Error(`Refusing to write grades into a runs folder: ${out}`);
  }
}

function readJson(file: string): any {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function writeJson(file: string, data: unknown) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export {
  REPO_ROOT,
  RUNS_DIR,
  GRADES_DIR,
  loadServerEnv,
  requireAnthropic,
  newRunDir,
  resolveRunDir,
  gitIn,
  notInGit,
  gradesDir,
  refuseRunsFolder,
  readJson,
  writeJson,
  sleep,
};
