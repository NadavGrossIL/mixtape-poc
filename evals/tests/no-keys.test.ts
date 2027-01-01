// selftest.ts imports the old scripts and then starts every grader test. If
// one of them loaded server/.env on import, each test would run with real keys.

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const EVALS = path.join(import.meta.dirname, "..");

test("importing an eval script does not load the keys", () => {
  const scripts = fs.readdirSync(EVALS).filter((f) => f.endsWith(".ts") && f !== "selftest.ts").map((f) => path.join(EVALS, f));
  // The stand-in means the real file is never opened, here or by dotenv.
  const code = `
    import fs from "node:fs";
    const read = fs.readFileSync;
    fs.readFileSync = (file, ...rest) => (String(file).endsWith("server/.env") ? "ANTHROPIC_API_KEY=stand-in" : read(file, ...rest));
    for (const script of ${JSON.stringify(scripts)}) {
      await import(script);
      if (process.env.ANTHROPIC_API_KEY) throw new Error("the key was loaded by " + script);
    }
    console.log("no key");
  `;
  const { stdout, stderr } = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    encoding: "utf8",
    env: { PATH: process.env.PATH },
    timeout: 60_000,
  });
  assert.equal(stdout.trim(), "no key", stderr);
});
