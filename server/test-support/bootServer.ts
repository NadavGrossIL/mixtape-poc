// Boots the real server (index.ts) as its own process, for routes.test.ts.
//
// It runs from a throwaway copy of server/, not from the checkout: the token
// store, the counters and the search cache are written next to the code, so a
// test run in place would read and overwrite the developer's own. The copy
// also has no .env, so no real key can reach it. node_modules is linked.

import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const SERVER = path.join(import.meta.dirname, "..");
const CLIENT = path.join(SERVER, "..", "client");

function copyServer(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mixtape-routes-"));
  const to = path.join(root, "server");
  // Code and recordings only. Everything else in server/ is data or secrets.
  fs.cpSync(SERVER, to, {
    recursive: true,
    filter: (from) => {
      const rel = path.relative(SERVER, from);
      if (rel === "") return true;
      if (/^(node_modules|test|test-support|shares|cards)(\/|$)/.test(rel) || path.basename(rel).startsWith(".")) return false;
      return fs.statSync(from).isDirectory() || rel.endsWith(".ts") || rel === "package.json" || rel.startsWith("mock/");
    },
  });
  fs.symlinkSync(path.join(SERVER, "node_modules"), path.join(to, "node_modules"), "dir");
  // A stand-in for the built client: the page's own HTML, so the share page's
  // tag rewriting runs on the real tags, and one hashed asset.
  fs.mkdirSync(path.join(root, "client", "dist", "assets"), { recursive: true });
  fs.writeFileSync(path.join(root, "client", "dist", "assets", "index-abc123.js"), "// the app\n");
  fs.copyFileSync(path.join(CLIENT, "index.html"), path.join(root, "client", "dist", "index.html"));
  return root;
}

async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

export async function bootServer(upstreamUrl: string, env: Record<string, string> = {}) {
  const root = copyServer();
  const dataDir = path.join(root, "data");
  fs.mkdirSync(dataDir);
  const port = await freePort();
  const child = spawn(
    process.execPath,
    ["--import", pathToFileURL(path.join(import.meta.dirname, "rerouteFetch.ts")).href, "index.ts"],
    {
      cwd: path.join(root, "server"),
      // A fresh environment, not this one plus a few: nothing the developer
      // has exported can change what is being tested.
      env: {
        PATH: process.env.PATH,
        FAKE_UPSTREAM: upstreamUrl,
        PORT: String(port),
        DATA_DIR: dataDir,
        SPOTIFY_CLIENT_ID: "test-client",
        SPOTIFY_CLIENT_SECRET: "test-client-secret",
        SPOTIFY_REFRESH_TOKEN: "owner-refresh",
        SPOTIFY_HOST_REFRESH_TOKEN: "host-refresh",
        ANTHROPIC_API_KEY: "test-key",
        SESSION_SECRET: "test-session-secret",
        ...env,
      },
    }
  );
  // A test file that dies half way must not leave its server running.
  process.once("exit", () => child.kill("SIGKILL"));
  let output = "";
  const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
  await new Promise<void>((resolve, reject) => {
    const hear = (chunk: Buffer) => {
      output += chunk;
      if (output.includes("server listening on")) resolve();
    };
    child.stdout.on("data", hear);
    child.stderr.on("data", hear);
    void exited.then((code) => reject(new Error(`the server exited (${code}) before it was listening:\n${output}`)));
  });

  return {
    url: `http://127.0.0.1:${port}`,
    dataDir,
    log: () => output,
    exited,
    signal: (name: NodeJS.Signals) => child.kill(name),
    stop: async () => {
      child.kill("SIGKILL");
      await exited;
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

export type BootedServer = Awaited<ReturnType<typeof bootServer>>;

// ── reading a stream ─────────────────────────────────────────

export type Frame = { event: string; data: any };

// Every whole event in an SSE body. Comments (the heartbeat) are skipped.
export function framesOf(text: string): Frame[] {
  return text
    .split("\n\n")
    .map((block) => ({
      event: /^event: (.*)$/m.exec(block)?.[1] ?? "",
      data: /^data: (.*)$/m.exec(block)?.[1],
    }))
    .filter((f): f is { event: string; data: string } => f.event !== "" && f.data !== undefined)
    .map((f) => ({ event: f.event, data: JSON.parse(f.data) }));
}
