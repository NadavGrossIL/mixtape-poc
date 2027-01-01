// The browser's stream reader (client/src/sse.ts readSSE): what the server
// wrote is what the caller hears, however the network cut it up.

import test from "node:test";
import assert from "node:assert";
import { readSSE, StreamDroppedError } from "../../client/src/sse.ts";

const bytes = (s: string) => new TextEncoder().encode(s);

// Read a stream that arrives in exactly these pieces.
async function heard(...pieces: (string | Uint8Array)[]) {
  const events: [string, unknown][] = [];
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const p of pieces) c.enqueue(typeof p === "string" ? bytes(p) : p);
      c.close();
    },
  });
  await readSSE<[string, unknown]>(new Response(body), (event, data) => void events.push([event, data]));
  return events;
}

test("an event split across chunks is heard once, whole", async () => {
  const wire = 'event: track\ndata: {"index":0,"title":"Song"}\n\n';
  // cut at every place: inside the name, the JSON and the blank line
  for (let i = 1; i < wire.length; i++) {
    assert.deepEqual(await heard(wire.slice(0, i), wire.slice(i)), [["track", { index: 0, title: "Song" }]], `cut at ${i}`);
  }
});

test("a multi-byte character split across chunks survives", async () => {
  const wire = bytes('event: track\ndata: {"artist":"Björk","title":"שיר 🎧"}\n\n');
  for (let i = 1; i < wire.length; i++) {
    assert.deepEqual(
      await heard(wire.slice(0, i), wire.slice(i)),
      [["track", { artist: "Björk", title: "שיר 🎧" }]],
      `cut at byte ${i}`
    );
  }
});

test("several events in one chunk are all heard, in order", async () => {
  assert.deepEqual(await heard('event: a\ndata: {"n":1}\n\nevent: b\ndata: {"n":2}\n\nevent: a\ndata: {"n":3}\n\n'), [
    ["a", { n: 1 }],
    ["b", { n: 2 }],
    ["a", { n: 3 }],
  ]);
});

test("a last event cut off by a dropped connection is not heard, however complete it looks", async () => {
  const whole = 'event: track\ndata: {"n":1}\n\n';
  assert.deepEqual(await heard(whole, 'event: done\ndata: {"ca'), [["track", { n: 1 }]]);
  // all but the blank line that would end it
  assert.deepEqual(await heard(whole, 'event: done\ndata: {"card":{}}\n'), [["track", { n: 1 }]]);
});

test("a comment line (the server's heartbeat) is not an event", async () => {
  assert.deepEqual(await heard(": ping\n\n"), []);
  assert.deepEqual(await heard('event: a\ndata: {"n":1}\n\n', ": ping\n\n", 'event: b\ndata: {"n":2}\n\n'), [
    ["a", { n: 1 }],
    ["b", { n: 2 }],
  ]);
});

// Read a stream that sends `wire`, then breaks with `error`.
async function heardUntil(wire: string, error: Error) {
  const events: string[] = [];
  let sent = false;
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (sent) return c.error(error);
      sent = true;
      c.enqueue(bytes(wire));
    },
  });
  const read = readSSE<[string, unknown]>(new Response(body), (event) => void events.push(event));
  return { events, end: await read.then(() => "finished", (e: unknown) => e) };
}
const TRACK = 'event: track\ndata: {"n":1}\n\n';
const DONE = 'event: done\ndata: {"card":{}}\n\n';
// what Chrome's reader rejects with when the connection is cut
const CUT = new TypeError("network error");

test("a connection cut midway is a dropped stream, whatever the browser calls it", async () => {
  const { events, end } = await heardUntil(TRACK, CUT);
  assert.deepEqual(events, ["track"]);
  assert.ok(end instanceof StreamDroppedError);
});

test("STOP is not a dropped stream", async () => {
  const stop = new DOMException("The user aborted a request.", "AbortError");
  assert.strictEqual((await heardUntil(TRACK, stop)).end, stop);
});

test("a finished run stays finished, whatever comes after its done", async () => {
  assert.deepEqual(await heardUntil(TRACK + DONE, CUT), { events: ["track", "done"], end: "finished" });
  assert.deepEqual(await heard(DONE, 'event: error\ndata: {"message":"late"}\n\n'), [["done", { card: {} }]]);
});
