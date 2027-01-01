// The heartbeat on the run streams: a quiet stream gets a comment line every
// 15 s, and nothing is ever written to a response that has ended or closed.

import test from "node:test";
import assert from "node:assert";
import { EventEmitter } from "node:events";
import { HEARTBEAT_MS, startHeartbeat } from "../heartbeat.ts";

// A clock that moves only when told to.
function fakeClock() {
  let t = 0;
  const timers = new Set<{ fn: () => void; ms: number; next: number }>();
  return {
    running: () => timers.size,
    every: (fn: () => void, ms: number) => {
      const timer = { fn, ms, next: t + ms };
      timers.add(timer);
      return () => void timers.delete(timer);
    },
    pass(ms: number) {
      for (const end = t + ms; t < end; ) {
        t++;
        for (const timer of [...timers]) {
          if (timer.next !== t) continue;
          timer.next += timer.ms;
          timer.fn();
        }
      }
    },
  };
}

// The parts of an Express response the heartbeat touches.
class FakeResponse extends EventEmitter {
  writableEnded = false;
  destroyed = false;
  written: string[] = [];
  write(s: string) {
    assert.ok(!this.writableEnded && !this.destroyed, "write after the end");
    this.written.push(s);
    return true;
  }
}

function setup() {
  const clock = fakeClock();
  const res = new FakeResponse();
  startHeartbeat(res, { every: clock.every });
  return { clock, res };
}

test("an open stream gets one comment line every 15 seconds", () => {
  const { clock, res } = setup();
  assert.equal(HEARTBEAT_MS, 15_000);
  clock.pass(14_999);
  assert.deepEqual(res.written, []);
  clock.pass(1);
  assert.deepEqual(res.written, [": ping\n\n"]);
  clock.pass(30_000);
  assert.equal(res.written.length, 3);
});

test("the timer stops when the response closes", () => {
  const { clock, res } = setup();
  clock.pass(15_000);
  res.destroyed = true;
  res.emit("close");
  assert.equal(clock.running(), 0);
  clock.pass(60_000);
  assert.equal(res.written.length, 1);
});

test("nothing is written between the end of the response and its close", () => {
  const { clock, res } = setup();
  res.writableEnded = true; // res.end() was called; "close" comes later
  clock.pass(15_000);
  assert.deepEqual(res.written, []);
});

test("nothing is written to a connection that is already destroyed", () => {
  const { clock, res } = setup();
  res.destroyed = true;
  clock.pass(15_000);
  assert.deepEqual(res.written, []);
});
