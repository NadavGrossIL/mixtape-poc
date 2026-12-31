// What a visitor gets when a route breaks. A small app, not the real one: a
// real route that throws on purpose would be a bug to keep.

import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { asyncRoute, makeErrorHandler } from "../http/errors.ts";

let counted = 0;
let server: Server;
let base = "";
const logged: string[] = [];
const realError = console.error;

before(async () => {
  console.error = (...args) => void logged.push(args.join(" "));
  const app = express();
  app.get("/api/late", asyncRoute(async () => {
    await new Promise((resolve) => setImmediate(resolve));
    throw new Error("the disk is full");
  }));
  app.get("/page", asyncRoute(async () => {
    throw new Error("the disk is full");
  }));
  app.get("/api/stream", asyncRoute(async (_req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write("event: curating\ndata: {}\n\n");
    throw new Error("half way");
  }));
  app.use(makeErrorHandler(() => counted++));
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  console.error = realError;
  server.close();
});

const get = (path: string) => fetch(base + path, { signal: AbortSignal.timeout(2000) });

test("a promise that rejects answers the request, and says nothing about why", async () => {
  const res = await get("/api/late");
  assert.deepEqual([res.status, await res.json()], [500, { error: "Something broke on our side.", code: "failed" }]);
  assert.match(logged.at(-1)!, /GET \/api\/late failed: Error: the disk is full/);
  assert.equal(counted, 1);
});

test("outside the API it is a line of text", async () => {
  const res = await get("/page");
  assert.deepEqual([res.status, await res.text()], [500, "Something broke on our side."]);
});

test("a stream that has started is cut, never ended as if it were complete", async () => {
  const res = await get("/api/stream");
  assert.equal(res.status, 200);
  await assert.rejects(res.text());
});
