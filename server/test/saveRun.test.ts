// A save's state moves the way App's setters used to move it: a start clears
// the last error and stage, a success records the playlist, every failure
// (the no-verified-songs refusal too) bumps the tick so the alert scrolls
// again, the save's end clears the stage, and a reset forgets the playlist
// and the error but never the tick.

import test from "node:test";
import assert from "node:assert";
import { saveIdle, saveRun, type SaveState } from "../../client/src/saveRun.ts";

const saving = (over: Partial<SaveState> = {}): SaveState => ({ ...saveIdle, saving: true, ...over });

test("started clears the error and the stage", () => {
  const before: SaveState = {
    ...saveIdle,
    stage: "ADDING 8 SONGS…",
    error: { tone: "error", title: "Couldn't save to Spotify.", action: "retry" },
    errorTick: 2,
  };
  assert.deepStrictEqual(saveRun(before, { type: "started" }), {
    ...saveIdle,
    saving: true,
    errorTick: 2,
  });
});

test("stage sets the label, and the same label twice is the same state", () => {
  const s = saveRun(saving(), { type: "stage", stage: "CREATING PLAYLIST…" });
  assert.strictEqual(s.stage, "CREATING PLAYLIST…");
  assert.strictEqual(saveRun(s, { type: "stage", stage: "CREATING PLAYLIST…" }), s);
});

test("succeeded sets the url and whether it is in the library", () => {
  const s = saveRun(saving(), { type: "succeeded", playlistUrl: "https://open.spotify.com/playlist/x", savedToLibrary: true });
  assert.strictEqual(s.playlistUrl, "https://open.spotify.com/playlist/x");
  assert.strictEqual(s.savedToLibrary, true);
  assert.strictEqual(s.saving, true); // until `finished`
});

test("succeeded records which take was pressed; a missing or bad take is none", () => {
  const s = saveRun(saving(), { type: "succeeded", playlistUrl: "u", savedToLibrary: false, take: 2 });
  assert.strictEqual(s.savedTake, 2);
  // it stays through the save's end
  assert.strictEqual(saveRun(s, { type: "finished" }).savedTake, 2);
  assert.strictEqual(saveRun(saving(), { type: "succeeded", playlistUrl: "u", savedToLibrary: false }).savedTake, null);
  for (const take of [0, -1, 1.5, Number.NaN, null]) {
    assert.strictEqual(saveRun(saving(), { type: "succeeded", playlistUrl: "u", savedToLibrary: false, take }).savedTake, null);
  }
  // a new run forgets it
  assert.strictEqual(saveRun(s, { type: "reset" }).savedTake, null);
});

test("failed sets the error and bumps the tick, even for the same line twice", () => {
  const error = { tone: "error" as const, title: "None found", action: null };
  const once = saveRun(saveIdle, { type: "failed", error });
  const twice = saveRun(once, { type: "failed", error });
  assert.deepStrictEqual(once.error, error);
  assert.strictEqual(once.errorTick, 1);
  assert.strictEqual(twice.errorTick, 2);
  assert.strictEqual(once.saving, false); // the refusal before any request
});

test("a cap refusal is a limit; a fault is an error", () => {
  const cap = saveRun(saving(), {
    type: "failed",
    error: { tone: "limit", title: "No more playlists can be saved today.", action: null },
  });
  const fault = saveRun(saving(), {
    type: "failed",
    error: { tone: "error", title: "Couldn't save to Spotify.", action: "retry" },
  });
  assert.strictEqual(cap.error?.tone, "limit");
  assert.strictEqual(fault.error?.tone, "error");
});

test("finished clears saving and the stage but keeps the error and the playlist", () => {
  const error = { tone: "limit" as const, title: "x", action: null };
  const before = saving({ stage: "ADDING 8 SONGS…", error, errorTick: 1, playlistUrl: "u", savedToLibrary: true });
  assert.deepStrictEqual(saveRun(before, { type: "finished" }), {
    saving: false,
    stage: null,
    playlistUrl: "u",
    savedToLibrary: true,
    savedTake: null,
    error,
    errorTick: 1,
  });
});

test("another card on screen ends the failure, and nothing else", () => {
  const error = { tone: "error" as const, title: "x", action: "retry" as const };
  const before: SaveState = { ...saveIdle, playlistUrl: "u", savedToLibrary: true, savedTake: 1, error, errorTick: 2 };
  assert.deepStrictEqual(saveRun(before, { type: "cardChanged" }), { ...before, error: null });
});

test("reset forgets the playlist and the error, and keeps the tick", () => {
  const before: SaveState = {
    ...saveIdle,
    playlistUrl: "u",
    savedToLibrary: true,
    savedTake: 3,
    error: { tone: "limit", title: "x", action: null },
    errorTick: 3,
  };
  assert.deepStrictEqual(saveRun(before, { type: "reset" }), { ...saveIdle, errorTick: 3 });
});
