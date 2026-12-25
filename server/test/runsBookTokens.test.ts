// Token counts reach the right run through the real LangChain curator: two
// runs at once, each inside inRun, each with a scripted model that reports
// its own usage — the curator's own log line must land on its own record.

import test from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AIMessage, fakeModel } from "langchain";

for (const name of ["LANGSMITH_TRACING", "LANGSMITH_TRACING_V2", "LANGCHAIN_TRACING", "LANGCHAIN_TRACING_V2"]) {
  process.env[name] = "false";
}

const { generateCard } = await import("../lc/curator-lc.ts");
const { makeRunsBook, inRun, tapTokens } = await import("../runsBook.ts");

const card = {
  title: "Slow Coffee",
  vibe: "for a window with rain on it",
  accent: "ember",
  tracks: Object.fromEntries(
    Array.from({ length: 8 }, (_, i) => [
      `track${i + 1}`,
      { ref: "none", artist: `Artist ${i + 1}`, title: `Song ${i + 1}`, note: `a reason for song ${i + 1} to be here` },
    ])
  ),
};

let n = 0;
function modelUsing(input: number, output: number) {
  const model = fakeModel();
  model.respond(
    new AIMessage({
      id: `m-${++n}`,
      content: "",
      tool_calls: [{ name: "create_mixtape", args: card, id: `c-${n}`, type: "tool_call" }],
      usage_metadata: { input_tokens: input, output_tokens: output, total_tokens: input + output },
    })
  );
  return model;
}

test("each run's tokens land on its own record, runs in parallel", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mixtape-runs-tok-"));
  const book = makeRunsBook({ dir });
  const a = book.start("new", "a");
  const b = book.start("new", "b");
  const search = async () => ({ tracks: { items: [] } });
  const original = console.log;
  console.log = (...args: unknown[]) => tapTokens({ msg: args.map(String).join(" ") });
  try {
    await Promise.all([
      inRun(a, () => generateCard("a", { model: modelUsing(1111, 11), search, owner: "t:a" })),
      inRun(b, () => generateCard("b", { model: modelUsing(2222, 22), search, owner: "t:b" })),
    ]);
  } finally {
    console.log = original;
  }
  const byPrompt = Object.fromEntries(book.snapshot().recent.map((r) => [r.prompt, [r.tokensIn, r.tokensOut]]));
  assert.deepEqual(byPrompt, { a: [1111, 11], b: [2222, 22] });
  fs.rmSync(dir, { recursive: true, force: true });
});
