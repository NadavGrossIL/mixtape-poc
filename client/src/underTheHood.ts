// "Under the hood": the run panel's detail, the list of steps, is one click
// away, closed by default, and the choice is remembered on this browser:
// opened once it stays open, on the wait and beside the card alike (one
// preference, held in App). Per-viewer convenience only, so localStorage,
// and every read and write is wrapped: storage can be blocked, full or edited
// by hand, and then the panel is simply closed.
//
// Pure: storage is passed in as a getter (reading `window.localStorage`
// itself can throw). Unit-tested in server/test/underTheHood.test.ts.

import type { StorageLike } from "./recent.ts";

export const HOOD_KEY = "mixtape.underTheHood";

export function readHoodOpen(getStorage: () => StorageLike): boolean {
  try {
    return getStorage().getItem(HOOD_KEY) === "open";
  } catch {
    return false;
  }
}

export function writeHoodOpen(getStorage: () => StorageLike, open: boolean): void {
  try {
    getStorage().setItem(HOOD_KEY, open ? "open" : "closed");
  } catch {
    // blocked storage: the choice lasts this page load only
  }
}

// The control's words: what it opens, where it is.
export type HoodPlace = "wait" | "halted" | "record";
// One control, one name, in every place and every state. The chevron that
// flips with aria-expanded says open or closed. `place` and `open` stay for
// the callers.
export function hoodLabel(_place: HoodPlace, _open: boolean): string {
  return "How it was made";
}
