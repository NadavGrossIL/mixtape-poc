// Letters the model spelled out. Now and then it escapes one twice, so what
// arrives in a title is the six characters \u00f6 and not "ö". The card would show
// them, and Spotify has no such song: 10 of the 11 songs it could not find in
// the saved eval runs were this.

import { ARTIST_FLOOR, artistScore } from "../trackMatch.ts";
import type { CatalogTrack } from "../trackMatch.ts";

const ESCAPE = /\\u([0-9a-f]{4})/gi;
// One that lost its "u" as well. Where it ends is anyone's guess, so it cannot
// be decoded.
const DAMAGED = /\\[0-9a-f]{4}/i;

// `delivery` with every string decoded, however deep. A track whose title is
// still damaged takes the title of the record behind its ref, if that is by the
// same artist. `lookup` finds the record.
function readEscapes<T>(delivery: T, lookup: (ref: string) => CatalogTrack | null): T {
  return JSON.parse(JSON.stringify(delivery), (_key, value) => {
    if (typeof value === "string") {
      return value.replace(ESCAPE, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    }
    // an object comes after what is in it, so its strings are decoded by now
    if (typeof value?.artist !== "string" || !DAMAGED.test(value.title)) return value;
    const record = lookup(value.ref);
    return record && artistScore(record.artists, value.artist) >= ARTIST_FLOOR ? { ...value, title: record.name } : value;
  });
}

export { readEscapes };
