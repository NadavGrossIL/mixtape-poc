// Pressing needs its own daily cap, for a reason generation doesn't have.
//
// /api/playlist takes its title and uris straight from the request body, so
// it is the one paid route a caller can reach WITHOUT going through the
// curator. Uncapped, a public URL means unlimited public playlists on the
// host account under a name the caller chose — and every press spends the
// Spotify quota the generation caps exist to protect, which is process-wide
// (spotify.ts), so a flood takes the app down for everyone for hours.
//
// The limits are DERIVED from the generation limits rather than configured
// separately. A visitor's press follows a generate or an adjust, both of which
// already spent a generation slot, so press limits that were tighter than
// generation limits would refuse someone their last legitimate save.
//
// A press that left nothing on Spotify gives its slot in the shared total back.
// Otherwise, while Spotify is down, two people pressing again use up the day
// for every other guest.

import { makeCaps } from "./caps.ts";
import type { CapLimits } from "./caps.ts";

// Slack over the generation cap, for the presses that don't map 1:1 onto a
// generation: re-pressing a card after an adjustment, and a retried save.
const PRESS_HEADROOM = 3;

function pressLimits(generate: CapLimits): CapLimits {
  return {
    perAccount: generate.perAccount + PRESS_HEADROOM,
    perGuest: generate.perGuest + PRESS_HEADROOM,
    perIp: generate.perIp + PRESS_HEADROOM,
    allGuests: generate.allGuests + PRESS_HEADROOM,
  };
}

// One line for every tier: whether it's their own limit or everyone's, the
// answer is the same and it isn't an error. The button says "save", so this
// does too.
const PRESS_REFUSAL = "no more playlists can be saved today — come back tomorrow.";

function makePressCaps(generate: CapLimits) {
  const caps = makeCaps(pressLimits(generate));
  return {
    refusal(user: string, ip: string, day: string): string | null {
      return caps.refused(user, ip, day) ? PRESS_REFUSAL : null;
    },
    count(user: string, ip: string, day: string) {
      caps.count(user, ip, day);
    },
    giveBack(user: string, day: string) {
      caps.giveBack(user, day);
    },
  };
}

export { makePressCaps, pressLimits, PRESS_HEADROOM, PRESS_REFUSAL };
