// For the stores that keep small JSON files: usage, metrics, the shelf, the runs
// book, share pages, the curator's cards.

import fs from "node:fs";
import { errorMessage } from "./errors.ts";

// The parsed value, still to be checked by the store; undefined when there is
// no file. A file that is there but can't be read is moved to <file>.bad: the
// store starts empty, and its next write would replace the only copy. Never
// throws, because stores read at boot and inside a request.
function readJson(file: string): unknown {
  if (!fs.existsSync(file)) return undefined;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    let outcome = `kept as ${file}.bad`;
    try {
      fs.renameSync(file, `${file}.bad`);
    } catch {
      outcome = "and it can't be moved aside";
    }
    console.warn(`[data] can't read ${file}: ${errorMessage(err)} — ${outcome}`);
    return undefined;
  }
}

// Written next to the file, then renamed over it, so a crash in the middle
// leaves the old file whole. Throws: what a failed write costs differs, so
// each store says that itself.
function writeJson(file: string, value: unknown): void {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  // The mode above applies only when the file is created, and a crash can
  // leave an older .tmp behind.
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

export { readJson, writeJson };
