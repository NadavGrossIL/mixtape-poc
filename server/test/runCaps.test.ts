// A guest's day: each kind of run has its own allowance and is refused in
// its own words, one kind running out never blocks another, and the totals
// that bound the bill still hold whatever the kinds say.

import test from "node:test";
import assert from "node:assert";
import {
  guestTotal,
  makeRunCaps,
  refundsRun,
  runLimitsFrom,
  type RunKind,
  type RunLimits,
} from "../runCaps.ts";
import type { RunFailureCode } from "../failureCode.ts";

const DAY = "2026-11-23";
const limits: RunLimits = {
  guest: { mixtape: 2, refine: 2, replace: 5 },
  perAccount: 25,
  perIp: 20,
  allGuests: 50,
};

function spend(
  caps: ReturnType<typeof makeRunCaps>,
  user: string,
  kind: RunKind,
  ip = "1.1.1.1",
  day = DAY
) {
  const refusal = caps.verdict(user, ip, day, kind)?.line ?? null;
  if (!refusal) caps.count(user, ip, day, kind);
  return refusal;
}

test("a guest gets 2 mixtapes, 2 refines and 5 replaces, each on its own", () => {
  const caps = makeRunCaps(limits);
  for (const kind of ["mixtape", "refine", "replace"] as const) {
    for (let i = 0; i < limits.guest[kind]; i++) {
      assert.strictEqual(spend(caps, "anon:a", kind), null, `${kind} ${i + 1} refused`);
    }
    assert.ok(spend(caps, "anon:a", kind), `${kind} past the limit went through`);
  }
});

test("running out of replaces leaves refines working, and says so", () => {
  const caps = makeRunCaps(limits);
  for (let i = 0; i < 5; i++) spend(caps, "anon:a", "replace");
  assert.strictEqual(
    spend(caps, "anon:a", "replace"),
    "sorry, that’s your 5 replaces for today. you can still refine it, or save this mixtape."
  );
  assert.strictEqual(spend(caps, "anon:a", "refine"), null);
});

test("with both used up, the line only offers the save", () => {
  const caps = makeRunCaps(limits);
  for (let i = 0; i < 5; i++) spend(caps, "anon:a", "replace");
  for (let i = 0; i < 2; i++) spend(caps, "anon:a", "refine");
  assert.strictEqual(
    spend(caps, "anon:a", "refine"),
    "sorry, that’s your 2 refines for today. this mixtape is still yours to save."
  );
});

test("a refused refine with replaces left points at them", () => {
  const caps = makeRunCaps(limits);
  for (let i = 0; i < 2; i++) spend(caps, "anon:a", "refine");
  assert.strictEqual(
    spend(caps, "anon:a", "refine"),
    "sorry, that’s your 2 refines for today. you can still replace a song, or save this mixtape."
  );
});

test("the new-mixtape limit says come back tomorrow, in the singular when it is 1", () => {
  const caps = makeRunCaps(limits);
  spend(caps, "anon:a", "mixtape");
  spend(caps, "anon:a", "mixtape");
  assert.strictEqual(
    spend(caps, "anon:a", "mixtape"),
    "sorry, that’s your 2 new mixtapes for today. come back tomorrow for more."
  );
  const one = makeRunCaps({ ...limits, guest: { ...limits.guest, mixtape: 1 } });
  spend(one, "anon:b", "mixtape");
  assert.match(spend(one, "anon:b", "mixtape")!, /your 1 new mixtape for today/);
});

test("a refused run spends nothing", () => {
  // the third mixtape is refused, so it doesn't count against the network
  const tight = makeRunCaps({ ...limits, perIp: 3 });
  for (let i = 0; i < 3; i++) spend(tight, "anon:a", "mixtape");
  assert.strictEqual(spend(tight, "anon:b", "mixtape"), null);
});

test("fresh cookies from one network stop at the per-IP total", () => {
  const caps = makeRunCaps({ ...limits, perIp: 3 });
  for (let i = 0; i < 3; i++) assert.strictEqual(spend(caps, `anon:${i}`, "replace"), null);
  assert.strictEqual(
    spend(caps, "anon:fresh", "replace"),
    "that’s all for today from this network — come back tomorrow."
  );
  assert.strictEqual(spend(caps, "anon:fresh", "replace", "2.2.2.2"), null);
});

test("all guests together stop at the public ceiling", () => {
  const caps = makeRunCaps({ ...limits, allGuests: 2 });
  spend(caps, "anon:a", "mixtape", "1.1.1.1");
  spend(caps, "anon:b", "replace", "2.2.2.2");
  assert.match(spend(caps, "anon:c", "refine", "3.3.3.3")!, /all taken/);
});

test("a connected account has one total, whatever the kind", () => {
  const caps = makeRunCaps({ ...limits, perAccount: 3 });
  spend(caps, "user1", "mixtape");
  spend(caps, "user1", "mixtape");
  spend(caps, "user1", "mixtape"); // past the guest mixtape limit: accounts don't have one
  assert.match(spend(caps, "user1", "replace")!, /your 3 mixtapes and changes for today/);
});

test("a new day starts every allowance over", () => {
  const caps = makeRunCaps(limits);
  for (let i = 0; i < 2; i++) spend(caps, "anon:a", "mixtape");
  assert.ok(spend(caps, "anon:a", "mixtape"));
  assert.strictEqual(spend(caps, "anon:a", "mixtape", "1.1.1.1", "2026-11-24"), null);
});

test("the guest total adds every kind, for the press cap to derive from", () => {
  assert.strictEqual(guestTotal(limits), 9);
});

test("a refusal says which cap fired", () => {
  const caps = makeRunCaps({ ...limits, perIp: 3, allGuests: 4 });
  spend(caps, "anon:a", "mixtape");
  spend(caps, "anon:a", "mixtape");
  assert.equal(caps.verdict("anon:a", "1.1.1.1", DAY, "mixtape")?.code, "cap-mixtape");
  spend(caps, "anon:b", "refine"); // the network's third run
  assert.equal(caps.verdict("anon:c", "1.1.1.1", DAY, "replace")?.code, "cap-network");
  spend(caps, "anon:d", "replace", "2.2.2.2"); // everyone's fourth
  assert.equal(caps.verdict("anon:e", "3.3.3.3", DAY, "replace")?.code, "cap-everyone");
  assert.equal(caps.verdict("anon:e", "3.3.3.3", DAY, "replace")?.line, "today’s mixtapes are all taken — come back tomorrow.");
  assert.equal(caps.verdict("anon:a", "9.9.9.9", "2026-11-24", "mixtape"), null);
});

test("with a shared total used up, no guest is offered the other kind of change", () => {
  for (const [totals, code] of [[{ perIp: 9, allGuests: 2 }, "cap-everyone"], [{ perIp: 2, allGuests: 9 }, "cap-network"]] as const) {
    const caps = makeRunCaps({ ...limits, ...totals });
    for (let i = 0; i < 2; i++) spend(caps, "anon:a", "refine");
    assert.equal(caps.verdict("anon:a", "1.1.1.1", DAY, "refine")?.code, code);
  }
});

test("a connected account's refusal is cap-account", () => {
  const caps = makeRunCaps({ ...limits, perAccount: 1 });
  spend(caps, "spotifyuser", "mixtape");
  assert.equal(caps.verdict("spotifyuser", "1.1.1.1", DAY, "refine")?.code, "cap-account");
});

// A failure on our side does not cost the visitor a daily run, but the spend
// guards (per IP, all guests) stay spent.

test("refund: a guest gets that kind back, and only that kind", () => {
  const caps = makeRunCaps(limits);
  // one guest per kind: a guest gets only two refunds a day (the ceiling below)
  for (const kind of ["mixtape", "refine", "replace"] as const) {
    const user = `anon:${kind}`;
    let refund = () => false;
    for (let i = 0; i < limits.guest[kind]; i++) refund = caps.count(user, "1.1.1.1", DAY, kind);
    assert.ok(caps.verdict(user, "1.1.1.1", DAY, kind), `${kind} used up`);
    assert.strictEqual(refund(), true);
    assert.strictEqual(caps.verdict(user, "1.1.1.1", DAY, kind), null, `${kind} given back`);
    for (const other of ["mixtape", "refine", "replace"] as const) {
      if (other !== kind) assert.strictEqual(caps.verdict(user, "1.1.1.1", DAY, other), null);
    }
  }
});

test("refund: a connected account gets its daily total back", () => {
  const caps = makeRunCaps({ ...limits, perAccount: 1 });
  const refund = caps.count("spotify-friend", "1.1.1.1", DAY, "refine");
  assert.strictEqual(caps.verdict("spotify-friend", "1.1.1.1", DAY, "mixtape")?.code, "cap-account");
  assert.strictEqual(refund(), true);
  assert.strictEqual(caps.verdict("spotify-friend", "1.1.1.1", DAY, "mixtape"), null);
});

test("refund: the per-IP total stays spent", () => {
  const caps = makeRunCaps({ ...limits, perIp: 1 });
  const refund = caps.count("anon:a", "9.9.9.9", DAY, "mixtape");
  assert.strictEqual(refund(), true);
  // anon:a has its mixtape back, but the network's one run is still spent
  assert.strictEqual(caps.verdict("anon:a", "9.9.9.9", DAY, "mixtape")?.code, "cap-network");
  assert.strictEqual(caps.verdict("anon:b", "9.9.9.9", DAY, "refine")?.code, "cap-network");
});

test("refund: the all-guests total stays spent", () => {
  const caps = makeRunCaps({ ...limits, allGuests: 1 });
  const refund = caps.count("anon:a", "1.1.1.1", DAY, "mixtape");
  assert.strictEqual(refund(), true);
  assert.strictEqual(caps.verdict("anon:b", "2.2.2.2", DAY, "mixtape")?.code, "cap-everyone");
});

test("refund: once per run, never below zero", () => {
  const caps = makeRunCaps(limits);
  caps.count("anon:a", "1.1.1.1", DAY, "mixtape");
  const refund = caps.count("anon:a", "1.1.1.1", DAY, "mixtape");
  assert.strictEqual(refund(), true);
  assert.strictEqual(refund(), false, "a second call gives nothing back");
  // one run still counted: the allowance is 2, so one more fits and then no more
  assert.strictEqual(spend(caps, "anon:a", "mixtape"), null);
  assert.ok(spend(caps, "anon:a", "mixtape"));
  // uncount on its own never goes below zero
  const fresh = makeRunCaps(limits);
  assert.strictEqual(fresh.uncount("anon:z", DAY, "mixtape"), false);
  assert.strictEqual(fresh.uncount("spotify-z", DAY, "mixtape"), false);
  fresh.count("anon:z", "1.1.1.1", DAY, "replace");
  assert.strictEqual(fresh.uncount("anon:z", DAY, "replace"), true);
  assert.strictEqual(fresh.uncount("anon:z", DAY, "replace"), false);
  for (let i = 0; i < 2; i++) assert.strictEqual(spend(fresh, "anon:z", "mixtape"), null);
});

test("refund: a run counted yesterday and failing today leaves today alone", () => {
  const caps = makeRunCaps(limits);
  const NEXT = "2026-11-24";
  const lateRun = caps.count("anon:a", "1.1.1.1", DAY, "mixtape");
  // after midnight the visitor starts the new day's runs
  caps.count("anon:a", "1.1.1.1", NEXT, "mixtape");
  caps.count("anon:a", "1.1.1.1", NEXT, "mixtape");
  assert.ok(caps.verdict("anon:a", "1.1.1.1", NEXT, "mixtape"), "the new day is used up");
  assert.strictEqual(lateRun(), false, "nothing given back");
  assert.ok(caps.verdict("anon:a", "1.1.1.1", NEXT, "mixtape"), "the new day is untouched");
  // and a stale uncount for the account path too
  const acct = makeRunCaps({ ...limits, perAccount: 1 });
  const old = acct.count("spotify-friend", "1.1.1.1", DAY, "mixtape");
  acct.count("spotify-friend", "1.1.1.1", NEXT, "mixtape");
  assert.strictEqual(old(), false);
  assert.strictEqual(acct.verdict("spotify-friend", "1.1.1.1", NEXT, "mixtape")?.code, "cap-account");
});

test("which failures are refunded: ours only", () => {
  const table: Record<RunFailureCode, boolean> = {
    "curator-busy": true,
    "curator-offline": true,
    "no-card": false, // the prompt can cause it
    deadline: true,
    quota: true,
    "spotify-auth": true,
    "seed-unreadable": false,
    failed: false,
  };
  for (const [code, want] of Object.entries(table)) {
    assert.strictEqual(refundsRun(code as RunFailureCode), want, code);
  }
});

// A refund is only as safe as the claim that the failure was ours, so at most
// two a day per visitor, every kind together.

test("refund ceiling: a guest gets two failures back a day, then they stay counted", () => {
  const caps = makeRunCaps({ ...limits, guest: { mixtape: 5, refine: 5, replace: 5 } });
  const a = caps.count("anon:a", "1.1.1.1", DAY, "mixtape");
  const b = caps.count("anon:a", "1.1.1.1", DAY, "replace");
  const c = caps.count("anon:a", "1.1.1.1", DAY, "refine");
  assert.strictEqual(a(), true);
  assert.strictEqual(b(), true);
  assert.strictEqual(c(), false, "the third refund of the day, whatever its kind, is refused");
  // the refine stayed spent; the refunded mixtape and replace are back
  const left = (kind: RunKind) => {
    let n = 0;
    while (spend(caps, "anon:a", kind) === null) n++;
    return n;
  };
  assert.deepStrictEqual([left("mixtape"), left("replace"), left("refine")], [5, 5, 4]);
  // another guest has its own two
  const other = caps.count("anon:b", "2.2.2.2", DAY, "mixtape");
  assert.strictEqual(other(), true);
});

test("refund ceiling: a connected account gets two back a day, and a new day starts over", () => {
  const caps = makeRunCaps({ ...limits, perAccount: 100 });
  const refunds = [1, 2, 3].map(() => caps.count("spotify-friend", "1.1.1.1", DAY, "refine"));
  assert.deepStrictEqual(refunds.map((r) => r()), [true, true, false]);
  const NEXT = "2026-11-24";
  const tomorrow = [1, 2, 3].map(() => caps.count("spotify-friend", "1.1.1.1", NEXT, "mixtape"));
  assert.deepStrictEqual(tomorrow.map((r) => r()), [true, true, false]);
});

test("refund ceiling: a refund that gives nothing back does not use one up", () => {
  const caps = makeRunCaps(limits);
  // a stale refund (counted yesterday, failing after today's first run)
  // returns false and spends no give-back
  const stale = caps.count("anon:a", "1.1.1.1", "2026-11-22", "mixtape");
  caps.count("anon:a", "1.1.1.1", DAY, "mixtape");
  assert.strictEqual(stale(), false);
  const zero = caps.count("anon:z", "1.1.1.1", DAY, "mixtape");
  assert.strictEqual(zero(), true);
  assert.strictEqual(zero(), false, "a second call of the same refund is not a give-back");
  assert.strictEqual(caps.uncount("anon:a", DAY, "refine"), false, "nothing counted, nothing to give");
  const x = caps.count("anon:a", "1.1.1.1", DAY, "mixtape");
  const y = caps.count("anon:a", "1.1.1.1", DAY, "replace");
  assert.strictEqual(x(), true);
  assert.strictEqual(y(), true);
});

const DEFAULTS: RunLimits = {
  guest: { mixtape: 2, refine: 2, replace: 5 },
  perAccount: 25,
  perIp: 20,
  allGuests: 12,
};

test("the live limits, with nothing set in the environment", () => {
  assert.deepStrictEqual(runLimitsFrom({}), DEFAULTS);
});

test("each limit is overridden by its own environment variable", () => {
  assert.deepStrictEqual(
    runLimitsFrom({
      GUEST_MIXTAPE_DAILY_CAP: "31",
      GUEST_REFINE_DAILY_CAP: "32",
      GUEST_REPLACE_DAILY_CAP: "33",
      DAILY_GENERATIONS_PER_USER: "34",
      GUEST_IP_DAILY_CAP: "35",
      GUEST_TOTAL_DAILY_CAP: "36",
    }),
    { guest: { mixtape: 31, refine: 32, replace: 33 }, perAccount: 34, perIp: 35, allGuests: 36 }
  );
});

test("an empty, zero or unreadable override falls back to the default", () => {
  for (const bad of ["", "0", "lots"]) {
    assert.deepStrictEqual(
      runLimitsFrom({ GUEST_MIXTAPE_DAILY_CAP: bad, GUEST_TOTAL_DAILY_CAP: bad }),
      DEFAULTS,
      `for ${JSON.stringify(bad)}`
    );
  }
});
