// Keeps docs/product.md, design.md, security.md and architecture.md true, the
// settings in operations.md, and the links in the pages people start from.
//
// Those files are read before a change is made, so a stale line in them is
// worse than none. A test can't judge a principle, but it can catch the ways
// they go wrong in practice: a file or name they cite is gone, or the code
// grew something the doc makes a promise about (a route, a model tool, a
// font). When one of these fails, decide which side is wrong. If the change
// was meant, update the doc AND the list here in the same commit.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { CURATOR_TOOL, REPLACE_TOOL, SEARCH_TOOL } from "../curator.ts";

const ROOT = path.join(import.meta.dirname, "..", "..");
const DOCS = ["docs/product.md", "docs/design.md", "docs/security.md", "docs/architecture.md"];
// These also name commands and settings of other programs, so only their links are checked.
const START_PAGES = ["README.md", "SECURITY.md", "evals/README.md", "docs/operations.md"];
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), "utf8");

function sourceUnder(dir: string, ext: RegExp): string {
  return fs
    .readdirSync(path.join(ROOT, dir), { recursive: true, encoding: "utf8" })
    .filter((f) => ext.test(f) && !/(^|\/)(node_modules|test|test-support)\//.test(f))
    .map((f) => read(path.join(dir, f)))
    .join("\n");
}

const STYLES = sourceUnder("client/src/styles", /\.css$/);
const SOURCE = [sourceUnder("server", /\.ts$/), sourceUnder("client/src", /\.tsx?$/), STYLES].join("\n");

// The HTTP layer (server/app.ts, http/, routes/), one text per file.
const HTTP = [
  read("server/app.ts"),
  ...["server/http", "server/routes"].flatMap((dir) => fs.readdirSync(path.join(ROOT, dir)).map((f) => read(path.join(dir, f)))),
];

for (const doc of [...DOCS, ...START_PAGES]) {
  test(`${doc}: every relative link opens a file`, () => {
    for (const [, target] of read(doc).matchAll(/\]\(([^)#]+)[^)]*\)/g)) {
      if (/^https?:/.test(target!)) continue;
      const file = path.join(ROOT, path.dirname(doc), target!);
      assert.ok(fs.existsSync(file), `${doc} links to ${target}, which is gone`);
    }
  });
}

for (const doc of DOCS) {
  test(`${doc}: every name in backticks still exists`, () => {
    for (const [, name] of read(doc).matchAll(/`([^`\n]+)`/g)) {
      const exists = fs.existsSync(path.join(ROOT, name!)) || SOURCE.includes(name!.replace(/\*$/, ""));
      assert.ok(exists, `${doc} mentions \`${name}\`, which is no longer in the repo`);
    }
  });
}

// ── operations.md ────────────────────────────────────────────

test("operations.md: names every setting the code reads", () => {
  const page = read("docs/operations.md");
  const settings = new Set([...SOURCE.matchAll(/\benv\.([A-Z][A-Z_]{3,})/g)].map((m) => m[1]!));
  settings.delete("LC_ADJUST"); // the demo at the end of lc/curator-lc.ts, not the server
  assert.ok(settings.size > 20, "found too few: this test no longer reads the code correctly");
  assert.deepEqual([...settings].filter((name) => !page.includes("`" + name)), [], "add a row to docs/operations.md");
});

// ── security.md ──────────────────────────────────────────────

// What a route does is tested for real in routes.test.ts. These read the source
// instead, because they are about the route nobody has written a test for yet.
//
// Each route's own text: from its router.get/router.post to the next one.
const routes = HTTP.flatMap((file) => file.split(/^\s*(?=(?:app|router)\.(?:get|post|put|patch|delete|all)\()/m).slice(1)).map(
  (body) => {
    const [, method, route] = body.match(/^\w+\.(\w+)\(\s*["'`]([^"'`]+)/) ?? [];
    assert.ok(method && route, `could not read this route: ${body.slice(0, 80)}`);
    return { name: `${method.toUpperCase()} ${route}`, method, route, body };
  }
);

test("security.md: every state-changing /api route refuses other sites", () => {
  const writes = routes.filter((r) => r.method !== "get" && r.route.startsWith("/api/"));
  assert.ok(writes.length > 0, "found no routes: this test no longer reads the route files correctly");
  for (const r of writes) assert.match(r.body.split("=>")[0]!, /sameOriginOnly/, `${r.name} lacks sameOriginOnly`);
});

// Every route a stranger can call. A new route is owner-only or belongs here,
// and adding it here is the moment to reread docs/security.md: what does it
// cost, whose data does it show, and which cap covers it?
const OPEN_TO_STRANGERS = [
  "GET *", // the built client
  "GET /api/latest",
  "GET /api/mixtape/:id",
  "GET /api/playlists", // needs a connected Spotify account
  "GET /auth/login",
  "GET /auth/status",
  "GET /callback",
  "GET /healthz",
  "GET /m/:id",
  "POST /api/adjust/stream",
  "POST /api/generate/stream",
  "POST /api/playlist",
  "POST /api/share",
  "POST /api/view",
  "POST /gate",
];

test("security.md: a route is owner-only or a known open one", () => {
  const open = routes.filter((r) => !/await requireOwner\(req, res\)/.test(r.body)).map((r) => r.name);
  assert.deepEqual(open.sort(), OPEN_TO_STRANGERS, "review docs/security.md, then update this list");
});

test("security.md: the shelf lists only a curated card's own songs", () => {
  const http = HTTP.join("\n");
  assert.match(http, /if \(hasCardSongs\(versions, uris\)\) \{\s*latest\.record\(/);
  assert.equal(http.match(/latest\.record\(/g)?.length, 1, "the shelf is written from one place");
});

test("security.md: the curator can only search and deliver", () => {
  assert.deepEqual(
    [SEARCH_TOOL.name, CURATOR_TOOL.name, REPLACE_TOOL.name],
    ["search_spotify", "create_mixtape", "replace_track"]
  );
  assert.match(
    read("server/lc/curator-lc.ts"),
    /tools: \[searchTool\(run\), deliverTool\(run\)\],/,
    "the agent's tools changed: review the threat model in docs/security.md"
  );
});

// ── design.md ────────────────────────────────────────────────

test("design.md: the type table names every font in use, and no other", () => {
  const generic = new Set(["serif", "sans-serif", "monospace", "inherit", "Times New Roman"]);
  const used = new Set<string>();
  for (const [, list] of STYLES.matchAll(/font-family:\s*([^;}]+)/g)) {
    for (const font of list!.split(",").map((f) => f.trim().replace(/["']/g, ""))) {
      if (!generic.has(font)) used.add(font);
    }
  }
  const table = read("docs/design.md").split("| Face | Job |")[1]!.split("\n\n")[0]!;
  const named = [...table.matchAll(/^\| ([A-Z][A-Za-z ]+?)(?: italic)? \|/gm)].map((m) => m[1]!);
  assert.deepEqual(named.sort(), [...used].sort());
});

test("design.md: the sizes it states are the tokens' sizes", () => {
  const doc = read("docs/design.md").replace(/\s+/g, " ");
  const px = (token: string) => STYLES.match(new RegExp(`${token}:\\s*(\\d+px)`))?.[1];
  assert.ok(doc.includes(`${px("--fs-2xs")} is the floor on the card, ${px("--fs-base")} in the run panel`));
  assert.ok(doc.includes(`Text fields are ${px("--fs-input")}`));
});
