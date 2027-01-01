// The daily caps are the only thing between a public URL and the bill —
// every limit must actually refuse, and a refusal must never count.

import test from "node:test";
import assert from "node:assert";
import { makeCaps } from "../caps.ts";

const DAY = "2026-08-25";
const limits = { perAccount: 3, perGuest: 2, perIp: 3, allGuests: 4 };

// One save: true when it was allowed.
function spend(caps: ReturnType<typeof makeCaps>, user: string, ip: string, day = DAY) {
  if (caps.refused(user, ip, day)) return false;
  caps.count(user, ip, day);
  return true;
}

test("a guest stops at the per-guest cap", () => {
  const caps = makeCaps(limits);
  assert.ok(spend(caps, "anon:a", "1.1.1.1"));
  assert.ok(spend(caps, "anon:a", "1.1.1.1"));
  assert.ok(!spend(caps, "anon:a", "1.1.1.1"));
});

test("new guest cookies from one IP share the IP cap", () => {
  const caps = makeCaps(limits);
  assert.ok(spend(caps, "anon:a", "1.1.1.1"));
  assert.ok(spend(caps, "anon:b", "1.1.1.1"));
  assert.ok(spend(caps, "anon:c", "1.1.1.1"));
  assert.ok(!spend(caps, "anon:d", "1.1.1.1")); // 4th cookie, same IP: refused
  assert.ok(spend(caps, "anon:d", "2.2.2.2")); // other IP: fine
});

test("all guests together stop at the global cap", () => {
  const caps = makeCaps(limits);
  for (const [u, ip] of [["anon:a", "1.1.1.1"], ["anon:b", "2.2.2.2"], ["anon:c", "3.3.3.3"], ["anon:d", "4.4.4.4"]]) {
    assert.ok(spend(caps, u!, ip!));
  }
  assert.ok(!spend(caps, "anon:e", "5.5.5.5"));
});

test("connected accounts have their own cap and never touch the guest pool", () => {
  const caps = makeCaps(limits);
  for (let i = 0; i < 3; i++) assert.ok(spend(caps, "spotify-friend", "1.1.1.1"));
  assert.ok(!spend(caps, "spotify-friend", "1.1.1.1"));
  // the guest pool is untouched by those four calls
  for (let i = 0; i < 4; i++) assert.ok(spend(caps, `anon:${i}`, `9.9.9.${i}`));
});

test("a refusal does not count, and the day rolls over", () => {
  const caps = makeCaps(limits);
  spend(caps, "anon:a", "1.1.1.1");
  spend(caps, "anon:a", "1.1.1.1");
  for (let i = 0; i < 10; i++) assert.ok(!spend(caps, "anon:a", "1.1.1.1")); // hammering
  assert.ok(spend(caps, "anon:b", "1.1.1.1")); // IP cap still has room: 2 used of 3
  const tomorrow = [1, 2, 3].map(() => spend(caps, "anon:a", "1.1.1.1", "2026-08-26"));
  assert.deepStrictEqual(tomorrow, [true, true, false], "a new day has its own cap");
});
