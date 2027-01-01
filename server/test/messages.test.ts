// The copy table (client/src/messages.ts): every failure code the server can
// send (server/failureCode.ts, the refusals' JSON `code`) maps to exactly one
// message, with one cause (the title) and one action (the body), for each kind
// of run. Nothing guest-only reaches the owner, and `detail` comes only from
// the server's `detail` field.

import test from "node:test";
import assert from "node:assert";
import { runNotice, saveNotice, shareNotice, songNumbers, takeNotice, undoAside, savedNotice, SHARE_LINK_BY_HAND, foundLegend, sentence } from "../../client/src/messages.ts";
import { classifyRunFailure, noStreamErrors, noteStreamError, responseFailure, streamFailure } from "../../client/src/runFailure.ts";
import { StreamDroppedError } from "../../client/src/sse.ts";
import type { RunFailureCode, RefusalCode } from "../../client/src/types.ts";

const RUN_CODES: RunFailureCode[] = ["quota", "curator-offline", "curator-busy", "deadline", "no-card", "seed-unreadable", "spotify-auth", "failed"];
const REFUSAL: [number, RefusalCode][] = [
  [400, "invalid"],
  [401, "locked"],
  [403, "cross-site"],
  [500, "curator-offline"],
  [429, "cap-mixtape"],
  [429, "cap-refine"],
  [429, "cap-replace"],
  [429, "cap-account"],
  [429, "cap-network"],
  [429, "cap-everyone"],
];
const home = { limited: true, written: 0, phase: null };

// a failure the way a hook would hold it: thrown, then classified
function fromStream(code: RunFailureCode, extra: { outage?: boolean; quota?: boolean; detail?: string; refunded?: boolean } = {}) {
  const acc = noStreamErrors();
  noteStreamError(acc, { message: "server line", code, ...extra }, "x failed");
  return classifyRunFailure(streamFailure(acc), true);
}
function fromRefusal(status: number, code: RefusalCode, line = "server line") {
  return classifyRunFailure(responseFailure(status, { error: line, code }, "x failed"), true);
}

for (const run of ["generate", "refine", "replace"] as const) {
  test(`${run}: every stream code has one cause and one action`, () => {
    const titles = new Map<string, string>();
    for (const code of RUN_CODES) {
      const outage = code === "curator-offline" || code === "curator-busy";
      const n = runNotice(run, fromStream(code, { outage, quota: code === "quota" }), home);
      assert.ok(n.title && /[.!?]$/.test(n.title), `${code}: title is one sentence`);
      assert.ok(n.body && n.body.length > 0, `${code}: an action`);
      assert.notStrictEqual(n.title, "Server line", `${code}: worded from the code, not the server line`);
      titles.set(code, n.title);
    }
    if (run === "generate") assert.strictEqual(new Set(titles.values()).size, RUN_CODES.length, "generate: one cause per code");
  });

  test(`${run}: every refusal code has one cause and one action`, () => {
    for (const [status, code] of REFUSAL) {
      const n = runNotice(run, fromRefusal(status, code), home);
      assert.ok(n.title, `${code}: title`);
      assert.ok(n.body, `${code}: action`);
      if (code.startsWith("cap-")) assert.strictEqual(n.tone, "limit", `${code} is a limit`);
    }
  });
}

test("generate copy, exact", () => {
  const g = (status: number, code: RefusalCode) => runNotice("generate", fromRefusal(status, code), home);
  assert.deepStrictEqual([g(429, "cap-mixtape").title, g(429, "cap-mixtape").body], ["That's today's new mixtapes used up.", "Come back tomorrow for more."]);
  assert.strictEqual(g(429, "cap-everyone").body, "Come back tomorrow — everyone shares one daily Spotify allowance.");
  assert.strictEqual(g(401, "locked").title, "This Mixtape is private right now.");
  const invalid = runNotice("generate", fromRefusal(400, "invalid", "that prompt is too long — keep it under 300 characters."), home);
  assert.strictEqual(invalid.title, "That prompt is too long — keep it under 300 characters.");
  assert.strictEqual(invalid.body, "Edit it and try again.");
  assert.strictEqual(runNotice("generate", fromStream("seed-unreadable"), home).title, "We couldn't read that playlist.");
  assert.strictEqual(runNotice("generate", fromStream("quota", { quota: true }), home).tone, "limit");
});

test("a cap with no code (older server) is the server's line, capitalised", () => {
  const n = runNotice("generate", classifyRunFailure(responseFailure(429, { error: "that's your 2 for today" }, "x"), true), home);
  assert.strictEqual(n.title, "That's your 2 for today");
  assert.strictEqual(n.tone, "limit");
});

test("offline, dropped and a fault", () => {
  assert.strictEqual(runNotice("generate", classifyRunFailure(new TypeError("Failed to fetch"), true), home).title, "You look offline.");
  assert.strictEqual(runNotice("generate", classifyRunFailure(new StreamDroppedError(), true), home).title, "The connection dropped mid-run.");
  assert.strictEqual(runNotice("refine", classifyRunFailure(new StreamDroppedError(), true), home).body, "Your card is unchanged — refine again to retry.");
  const fault = runNotice("refine", classifyRunFailure(new Error("Adjustment failed."), true), home);
  assert.strictEqual(fault.title, "That change didn't go through.");
  assert.strictEqual(fault.detail, null, "a fault's message never becomes the detail line");
});

test("a replace that failed speaks of no note: the visitor wrote none", () => {
  const failures = [
    ...RUN_CODES.map((code) => fromStream(code)),
    fromRefusal(400, "invalid"),
    classifyRunFailure(new StreamDroppedError(), true),
    classifyRunFailure(new StreamDroppedError(), false),
    classifyRunFailure(new Error("Adjustment failed."), true),
  ];
  for (const f of failures) assert.doesNotMatch(runNotice("replace", f, home).body!, /note|refine|shorten/i);
  assert.strictEqual(runNotice("replace", fromStream("failed"), home).body, "Your card is unchanged — try again.");
});

test("detail comes only from the server's detail field", () => {
  const n = runNotice("generate", fromStream("curator-busy", { outage: true, detail: "529 overloaded" }), home);
  assert.strictEqual(n.detail, "529 overloaded");
  assert.strictEqual(runNotice("generate", fromStream("failed"), home).detail, null);
});

test("generate stops, by phase, guest and owner", () => {
  const stop = { kind: "aborted" } as const;
  assert.deepStrictEqual(runNotice("generate", stop, { limited: true, written: 0, phase: "starting" }), {
    tone: "stopped",
    title: "Stopped before it started.",
    body: "It still counts toward today's mixtapes.",
  });
  assert.strictEqual(runNotice("generate", stop, { limited: false, written: 0, phase: null }).body, undefined);
  assert.strictEqual(runNotice("generate", stop, { limited: true, written: 0, phase: "searching" }).title, "Stopped while searching — no songs written yet.");
  const five = runNotice("generate", stop, { limited: true, written: 5, phase: "writing" });
  assert.strictEqual(five.title, "Stopped at 5 of 8 — nothing was saved.");
  assert.strictEqual(five.body, "Try again starts from scratch and uses another of today's mixtapes.");
  assert.strictEqual(runNotice("generate", stop, { limited: false, written: 5, phase: "writing" }).body, "Try again starts from scratch.");
  assert.strictEqual(runNotice("generate", stop, { limited: true, written: 8, phase: "checking" }).title, "Stopped while checking — 8 songs written, nothing saved.");
});

test("a halted failure tells a guest the retry is another of today's", () => {
  const f = fromStream("deadline");
  assert.strictEqual(runNotice("generate", f, { limited: true, written: 5, phase: "writing" }).body, "Try again — shorter, simpler prompts finish faster. It uses another of today's mixtapes.");
  assert.strictEqual(runNotice("generate", f, { limited: false, written: 5, phase: "writing" }).body, "Try again — shorter, simpler prompts finish faster.");
  assert.strictEqual(runNotice("generate", f, home).body, "Try again — shorter, simpler prompts finish faster.");
});

test("a deadline says \"Timed out\" first, as the sleeve and the timeline do", () => {
  for (const run of ["generate", "refine"] as const) {
    assert.match(runNotice(run, fromStream("deadline"), home).title, /^Timed out — /, run);
  }
});

test("refine caps read only the server's phrase for what is left", () => {
  const left = runNotice("refine", fromRefusal(429, "cap-refine", "that's your 2 refines for today — you can still replace a song or save this mixtape."), home);
  assert.strictEqual(left.body, "You can still replace a song, or save this mixtape.");
  const none = runNotice("refine", fromRefusal(429, "cap-refine", "that's your 2 refines for today."), home);
  assert.strictEqual(none.body, "This mixtape is still yours to save.");
  const rep = runNotice("replace", fromRefusal(429, "cap-replace", "5 replaces — you can still refine it."), home);
  assert.strictEqual(rep.body, "You can still refine it, or save this mixtape.");
});

test("refine and replace stops", () => {
  assert.strictEqual(runNotice("refine", { kind: "aborted" }, home).body, "It still counts toward today's refines.");
  assert.strictEqual(runNotice("replace", { kind: "aborted" }, home).body, "It still counts toward today's replaces.");
  assert.strictEqual(runNotice("refine", { kind: "aborted" }, { ...home, limited: false }).body, undefined);
});

test("save: every code and playlist state", () => {
  const ctx = { connected: false };
  assert.strictEqual(saveNotice({ kind: "no-verified" }, ctx).title, "None of these songs were found on Spotify, so there's nothing to save.");
  assert.strictEqual(saveNotice({ kind: "cap" }, ctx).title, "No more playlists can be saved today.");
  assert.strictEqual(saveNotice({ kind: "failed", code: "quota" }, ctx).tone, "limit");
  assert.strictEqual(saveNotice({ kind: "failed", message: "Spotify's daily limit for this app is used up — try tomorrow." }, ctx).tone, "limit");
  assert.strictEqual(saveNotice({ kind: "failed", code: "spotify-auth" }, ctx).action, null);
  const none = saveNotice({ kind: "failed", code: "save-failed", playlist: "none" }, ctx);
  assert.deepStrictEqual([none.title, none.action], ["Couldn't save — no playlist was made.", "retry"]);
  const gone = saveNotice({ kind: "failed", code: "save-failed", playlist: "discarded" }, ctx);
  assert.deepStrictEqual([gone.title, gone.action], ["Couldn't add the songs — nothing reached your Spotify library.", "retry"]);
  const made = saveNotice({ kind: "failed", code: "save-failed", playlist: "exists", playlistUrl: "https://open.spotify.com/playlist/x" }, ctx);
  assert.deepStrictEqual([made.title, made.action, made.playlistUrl], ["The playlist was made, but the last step failed.", "open", "https://open.spotify.com/playlist/x"]);
});

test("save: a playlist the server says nothing about is never said to be missing", () => {
  assert.strictEqual(saveNotice({ kind: "failed" }, { connected: false }).title, "Couldn't save to Spotify.");
  for (const connected of [false, true]) {
    const lost = saveNotice({ kind: "dropped" }, { connected });
    assert.match(lost.title, /can't tell if a playlist was made/);
    // only a connected visitor's own library can hold it already
    assert.strictEqual(/your Spotify library/.test(lost.aside!), connected);
  }
});

test("share", () => {
  assert.strictEqual(shareNotice("no-songs").title, "None of these songs were found on Spotify, so there's nothing to share.");
  assert.strictEqual(shareNotice("failed").title, "Couldn't make the share link.");
  assert.strictEqual(shareNotice("failed").body, "Try the share button again.");
});

test("outcomes", () => {
  assert.strictEqual(songNumbers([5, 1, 3]), "02, 04 and 06");
  assert.strictEqual(songNumbers([4]), "05");
  // the Notice draws the ✓, so no title starts with one
  assert.strictEqual(takeNotice({ kind: "changed", take: 2, positions: [1, 3, 5] }).title, "Take 2 — changed 02, 04 and 06.");
  assert.strictEqual(takeNotice({ kind: "undone", backTo: 1 }).title, "Back to take 1.");
  assert.strictEqual(takeNotice({ kind: "redone", take: 2, positions: [1, 3, 5], words: false }).title, "Take 2 is back — changed 02, 04 and 06.");
  assert.strictEqual(takeNotice({ kind: "replaced", take: 3, positions: [4] }).title, "Take 3 — replaced 05.");
  for (const n of [takeNotice({ kind: "words", take: 4 }), takeNotice({ kind: "undone", backTo: 3 })]) {
    assert.strictEqual(n.tone, "done");
    assert.ok(!n.title.startsWith("✓"));
  }
});

test("the undo note says going back is free", () => {
  assert.strictEqual(
    undoAside({ limited: true, connected: false, refineLimit: 2 }),
    "doesn't use a refine"
  );
  // the client doesn't know the number: never guessed
  assert.strictEqual(
    undoAside({ limited: true, connected: false }),
    "doesn't use a refine"
  );
  // a connected account has one total, not refines
  assert.strictEqual(
    undoAside({ limited: true, connected: true, refineLimit: 2 }),
    "doesn't count toward today's total"
  );
  // the owner: no allowance, nothing said
  assert.strictEqual(undoAside({ limited: false, connected: true }), undefined);
  for (const ctx of [{ limited: true, connected: false }, { limited: true, connected: true }]) {
    assert.ok(!/today's\.?$/.test(undoAside(ctx)!), "never ends on a bare \"today's\"");
    // it follows the undo link on the same line, so it never repeats its words
    assert.doesNotMatch(undoAside(ctx)!, /back/i);
  }
});

test("found legend", () => {
  assert.strictEqual(foundLegend(8, 8), "All 8 on Spotify");
  assert.strictEqual(foundLegend(7, 8), "7 of 8 on Spotify");
  assert.strictEqual(foundLegend(6, 8), "6 of 8 on Spotify");
  assert.strictEqual(sentence(" hi"), "Hi");
});

test("saved and the share link by hand are notices too", () => {
  assert.deepStrictEqual(savedNotice(true), { tone: "done", title: "Saved to your Spotify library." });
  assert.deepStrictEqual(savedNotice(false), {
    tone: "done",
    title: "Saved to Spotify as a public playlist.",
    body: "Open it and tap + in Spotify to keep it.",
  });
  assert.strictEqual(SHARE_LINK_BY_HAND.tone, "info");
});

test("curator-busy says the AI service was limiting us, our side, for a make and a refine", () => {
  const make = runNotice("generate", fromStream("curator-busy", { outage: true }), home);
  assert.strictEqual(make.title, "The AI service we use is rate-limiting us — our side, not yours.");
  assert.strictEqual(make.body, "Try again in a minute.");
  const refine = runNotice("refine", fromStream("curator-busy", { outage: true }), home);
  assert.strictEqual(refine.title, make.title);
  assert.strictEqual(refine.body, "Your card is unchanged — try again in a minute.");
  for (const n of [make, refine]) assert.ok(!/too many people/i.test(n.title));
});

// The stream's error event carries `refunded: true` only when the run was given
// back to the visitor's daily allowance.
test("a refunded failure tells a guest it didn't count, instead of the retry warning", () => {
  const f = fromStream("curator-busy", { outage: true, refunded: true });
  assert.strictEqual(f.kind !== "aborted" && f.refunded, true);
  const halted = runNotice("generate", f, { limited: true, written: 5, phase: "writing" });
  assert.strictEqual(halted.body, "Try again in a minute. This one didn't count toward today's mixtapes.");
  assert.ok(!/another of today's/.test(halted.body ?? ""));
  // no work kept: still said, since it is the reason a retry is free
  assert.strictEqual(runNotice("generate", f, { limited: true, written: 0, phase: null }).body, "Try again in a minute. This one didn't count toward today's mixtapes.");
  // the owner has no allowance: nothing to say
  assert.strictEqual(runNotice("generate", f, { limited: false, written: 5, phase: "writing" }).body, "Try again in a minute.");
  // a refine and a replace name their own allowance
  assert.strictEqual(runNotice("refine", f, { limited: true, written: 0, phase: null }).body, "Your card is unchanged — try again in a minute. This one didn't count toward today's refines.");
  assert.strictEqual(runNotice("replace", fromStream("deadline", { refunded: true }), { limited: true, written: 0, phase: null }).body, "Your card is unchanged — try again. This one didn't count toward today's replaces.");
  assert.strictEqual(runNotice("refine", f, { limited: false, written: 0, phase: null }).body, "Your card is unchanged — try again in a minute.");
});

test("without refunded, a halted guest is still told the retry uses another of today's", () => {
  const f = fromStream("curator-busy", { outage: true });
  assert.strictEqual(f.kind !== "aborted" && f.refunded, undefined);
  assert.strictEqual(runNotice("generate", f, { limited: true, written: 5, phase: "writing" }).body, "Try again in a minute. It uses another of today's mixtapes.");
});
