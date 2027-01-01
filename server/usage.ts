// Who has been using the app, per person, for the owner's eyes only
// (routes/owner.ts). metrics.ts has the counts without the people.
//
// index.ts keeps the file beside the code, like the tokens, and not in
// DATA_DIR: on the deployed host the names go with each redeploy, which is
// good enough for "which of my friends actually use this".

import path from "node:path";
import { errorMessage } from "./errors.ts";
import { readJson, writeJson } from "./jsonFile.ts";

// The count each event adds to.
const COUNT_OF = {
  login: "logins",
  generation: "generations",
  adjust: "adjusts",
  save: "saves",
} as const;

interface UsageRecord {
  name: string | null;
  firstSeen: number;
  lastSeen: number;
  logins: number;
  generations: number;
  adjusts: number;
  saves: number;
}

function makeUsage({ dir, now = Date.now }: { dir: string; now?: () => number }) {
  const file = path.join(dir, ".usage.json");
  let people: Record<string, UsageRecord> | null = null;
  let warned = false;

  function load(): Record<string, UsageRecord> {
    people ??= sanitize(readJson(file));
    return people;
  }

  // Written on every event: each one is a person doing something, so there is
  // no burst to save up. It runs inside their request, so it never throws.
  function record(id: string, name: string | null | undefined, event: keyof typeof COUNT_OF): void {
    const all = load();
    const at = now();
    const person = (all[id] ??= { name: null, firstSeen: at, lastSeen: at, logins: 0, generations: 0, adjusts: 0, saves: 0 });
    if (name) person.name = name;
    person.lastSeen = at;
    person[COUNT_OF[event]] += 1;
    try {
      writeJson(file, all);
    } catch (err) {
      if (!warned) {
        warned = true;
        console.warn(`[usage] can't write ${file}: ${errorMessage(err)} — counting in memory only`);
      }
    }
  }

  // Most recently active first.
  function list(): ({ id: string } & UsageRecord)[] {
    return Object.entries(load())
      .map(([id, person]) => ({ id, ...person }))
      .sort((a, b) => b.lastSeen - a.lastSeen);
  }

  return { record, list };
}

// No file, or a hand-edited one, reads as "nobody yet", never as NaN counts.
function sanitize(raw: unknown): Record<string, UsageRecord> {
  const out: Record<string, UsageRecord> = {};
  if (!raw || typeof raw !== "object") return out;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  for (const [id, p] of Object.entries(raw)) {
    if (!p || typeof p !== "object") continue;
    out[id] = {
      name: typeof p.name === "string" ? p.name : null,
      firstSeen: num(p.firstSeen),
      lastSeen: num(p.lastSeen),
      logins: num(p.logins),
      generations: num(p.generations),
      adjusts: num(p.adjusts),
      saves: num(p.saves),
    };
  }
  return out;
}

export { makeUsage };
