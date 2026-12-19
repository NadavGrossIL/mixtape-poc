// A judge that never leaves this machine: it answers from a script and keeps
// what it was sent. A run folder to point it at, too.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { readJson } from "../util.ts";

const USAGE = { input_tokens: 1000, output_tokens: 1000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };

// A reply that calls the record tool. `urls` are pages its search returned.
function recorded(tool: string, input: unknown, urls: string[] = []) {
  const search = urls.length ? [{ type: "web_search_tool_result", content: urls.map((url) => ({ type: "web_search_result", url })) }] : [];
  return {
    model: "claude-opus-5-5",
    stop_reason: "tool_use",
    usage: { ...USAGE, server_tool_use: { web_search_requests: urls.length ? 1 : 0 } },
    content: [...search, { type: "tool_use", id: "t", name: tool, input }],
  };
}
// The same reply, after a search whose outcome was `results`: an error object,
// an empty list, or undefined for a search the API reported but didn't show.
function searched(reply: any, results?: unknown) {
  const block = results === undefined ? [] : [{ type: "web_search_tool_result", content: results }];
  return { ...reply, usage: { ...reply.usage, server_tool_use: { web_search_requests: 1 } }, content: [...block, ...reply.content] };
}
const stopped = (stop_reason: string, content: unknown[] = [], more = {}) => ({ model: "claude-opus-5-5", stop_reason, usage: USAGE, content, ...more });

type Answer = ((request: any) => any) | object | Error;
// Each call takes the next answer; the last one repeats.
function fakeClient(...answers: Answer[]) {
  const sent: any[] = [];
  const options: any[] = [];
  return {
    sent,
    options,
    messages: {
      stream(request: any, opts: any) {
        sent.push(structuredClone(request));
        options.push(opts);
        const answer = answers[Math.min(sent.length, answers.length) - 1]!;
        const listeners: ((event: any) => void)[] = [];
        return {
          on: (_: string, listener: (event: any) => void) => listeners.push(listener),
          async finalMessage() {
            const reply: any = typeof answer === "function" ? (answer as any)(request) : answer;
            if (reply instanceof Error) throw reply;
            if (reply.streamed) for (const l of listeners) l(reply.streamed);
            return reply;
          },
        };
      },
    },
  };
}

const fixture = (name = "judge") => readJson(path.join(import.meta.dirname, "..", "fixtures", `${name}.json`));

function tempRun(t: TestContext, entries: unknown = fixture(), info?: object) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "judge-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const runDir = path.join(root, "runs", "run-1");
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, "cards.json"), JSON.stringify(entries));
  if (info) fs.writeFileSync(path.join(runDir, "run.json"), JSON.stringify(info));
  return { root, runDir, out: path.join(root, "grades"), grades: path.join(root, "grades", "run-1") };
}

export { fakeClient, fixture, recorded, searched, stopped, tempRun };
