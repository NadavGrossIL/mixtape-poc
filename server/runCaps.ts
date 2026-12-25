// Daily caps on curator runs, per KIND of run — pure, so the numbers that
// bound the bill are testable without a server or a paid run.
//
// A guest used to get one shared allowance (GUEST_DAILY_CAP) that a new
// mixtape, a typed refine and a one-song replace all spent alike. On launch
// day (2026-11-23) a visitor made one mixtape, replaced two songs and was
// told "that's your 3 mixtapes for today" — then tapped replace three more
// times, because nothing on screen matched what they had done. Replacing a
// song is the cheapest thing to keep doing (one changed track, ~$0.05, no new
// search plan), so it gets the biggest allowance, and each kind is refused in
// its own words.
//
// Guests are capped four ways: per kind per guest cookie (the allowance a
// visitor feels), per IP and all guests together (what stops minting fresh
// cookies, and what actually bounds the Anthropic bill and Spotify's shared
// search quota — see the comment over `runLimitsFrom` below). Connected
// accounts keep one total per account; they are the allowlisted friends.
//
// Which kind a run is comes from the client (`kind` on /api/adjust/stream).
// It is trusted on purpose: a refine dressed as a replace costs the same, and
// the per-IP and all-guests totals bound the bill whatever the label says.
//
// In-memory, like caps.ts: it resets on redeploy, which at this scale is fine.

import { isAnon } from "./session.ts";
import type { RunFailureCode } from "./failureCode.ts";

export type RunKind = "mixtape" | "refine" | "replace";

export const RUN_KINDS: readonly RunKind[] = ["mixtape", "refine", "replace"];

export interface RunLimits {
  // runs per guest per day, by kind
  guest: Record<RunKind, number>;
  perAccount: number;
  perIp: number;
  allGuests: number;
}

// The live limits: these defaults, unless the environment overrides one (unset,
// empty, zero or not a number all mean the default). A guest gets an allowance
// per kind of run; guests are cheap to mint, so the per-IP and all-guests
// totals are what bound the bill; the account cap is per allowlisted friend.
// GUEST_DAILY_CAP (one shared allowance) is no longer read.
//
// The all-guests default is sized to Spotify's daily SEARCH quota, not to the
// Anthropic bill: a run costs 8-30 searches against a few hundred a day, so a
// higher ceiling here doesn't serve more people, it just trips the breaker
// (spotify.ts) and takes the app down for everyone until it clears.
// That 8-30 is now a bound and not an estimate: one budget object per request
// is shared by the curator loop and track resolution (searchBudget.ts,
// REQUEST_SEARCH_BUDGET in sharedRun.ts), so the number these caps are sized
// against is the number actually enforced. It used to be an assumption the
// resolution half never read — worst case ~44.
export function runLimitsFrom(env: Record<string, string | undefined>): RunLimits {
  return {
    guest: {
      mixtape: Number(env.GUEST_MIXTAPE_DAILY_CAP) || 2,
      refine: Number(env.GUEST_REFINE_DAILY_CAP) || 2,
      replace: Number(env.GUEST_REPLACE_DAILY_CAP) || 5,
    },
    perAccount: Number(env.DAILY_GENERATIONS_PER_USER) || 25,
    // two guests' full allowance: people sharing one network (an office, a
    // phone carrier's NAT) shouldn't refuse each other on the first visit
    perIp: Number(env.GUEST_IP_DAILY_CAP) || 20,
    allGuests: Number(env.GUEST_TOTAL_DAILY_CAP) || 12,
  };
}

const ALL_GUESTS = "guests:all";

// Which cap refused a run: the guest's own allowance for that kind, a
// connected account's daily total, the per-network total, or everyone's.
export type CapCode = `cap-${RunKind}` | "cap-account" | "cap-network" | "cap-everyone";
export type CapVerdict = { code: CapCode; line: string };

// what each kind is called in a refusal, singular and plural
const NOUN: Record<RunKind, [string, string]> = {
  mixtape: ["new mixtape", "new mixtapes"],
  refine: ["refine", "refines"],
  replace: ["replace", "replaces"],
};

const noun = (kind: RunKind, n: number) => NOUN[kind][n === 1 ? 0 : 1];

function makeRunCaps(limits: RunLimits) {
  const counts = new Map<string, { day: string; count: number }>();

  const used = (key: string, day: string) => {
    const entry = counts.get(key);
    return entry && entry.day === day ? entry.count : 0;
  };
  const bump = (key: string, day: string) => {
    counts.set(key, { day, count: used(key, day) + 1 });
  };
  const left = (user: string, kind: RunKind, day: string) =>
    limits.guest[kind] - used(`${user}:${kind}`, day);

  // The guest's own limit for one kind, said so it names what they did and
  // what they can still do. A refine or replace is refused with a card on
  // screen, so the line says it can still be saved — a save never spends a
  // run (pressCaps.ts keeps its own, roomier ledger).
  function guestLine(user: string, kind: RunKind, day: string): string {
    const limit = limits.guest[kind];
    const head = `sorry, that’s your ${limit} ${noun(kind, limit)} for today.`;
    if (kind === "mixtape") return `${head} come back tomorrow for more.`;
    const other: RunKind = kind === "refine" ? "replace" : "refine";
    const otherLeft = left(user, other, day);
    if (otherLeft > 0) {
      return `${head} you can still ${other === "replace" ? "replace a song" : "refine it"}, or save this mixtape.`;
    }
    return `${head} this mixtape is still yours to save.`;
  }

  // The refusal, or null when the run may go ahead: which cap fired
  // (`code`, sent to the browser beside the line) and the line itself.
  // Counting is a separate call so a refused request never spends anything.
  function verdict(user: string, ip: string, day: string, kind: RunKind): CapVerdict | null {
    if (!isAnon(user)) {
      return used(user, day) < limits.perAccount
        ? null
        : {
            code: "cap-account",
            line: `that’s your ${limits.perAccount} mixtapes and changes for today — come back tomorrow.`,
          };
    }
    if (left(user, kind, day) <= 0) return { code: `cap-${kind}`, line: guestLine(user, kind, day) };
    if (used(`ip:${ip}`, day) >= limits.perIp) {
      // many guests behind one address (or one visitor minting cookies)
      return { code: "cap-network", line: "that’s all for today from this network — come back tomorrow." };
    }
    if (used(ALL_GUESTS, day) >= limits.allGuests) {
      // the public ceiling: Spotify's daily search quota is shared by
      // everyone, so "sold out" is the honest state — say it like one
      return { code: "cap-everyone", line: "today’s mixtapes are all taken — come back tomorrow." };
    }
    return null;
  }

  return {
    verdict,
    // The refusal line alone, or null when the run may go ahead.
    refusal(user: string, ip: string, day: string, kind: RunKind): string | null {
      return verdict(user, ip, day, kind)?.line ?? null;
    },
    // Spends the run. Returns its refund: a once-only call that gives the
    // allowance back (see `uncount`) for the day the run was counted on.
    count(user: string, ip: string, day: string, kind: RunKind): Refund {
      if (!isAnon(user)) {
        bump(user, day);
      } else {
        bump(`${user}:${kind}`, day);
        bump(`ip:${ip}`, day);
        bump(ALL_GUESTS, day);
      }
      let spent = false;
      return () => {
        if (spent) return false;
        spent = true;
        return uncount(user, day, kind);
      };
    },
    uncount,
  };

  // A run that failed on OUR side (refundsRun below) gives back the visitor's
  // own allowance: the guest's count for that kind, or a connected account's
  // daily total. The per-IP and all-guests totals are NOT given back: they
  // are spend guards, and a failed run still cost the model and Spotify.
  // `day` is the day the run was COUNTED on: a run that started before
  // midnight and failed after it finds a newer entry under that key and
  // leaves it alone. Never below zero. True only when something was given back.
  //
  // At most REFUNDS_PER_DAY give-backs per visitor per day, every kind added
  // up (2026-11-30). A refund is only as safe as the claim that the failure
  // was ours, and some can be steered from outside: a visitor who finds a
  // failure they can cause at will would otherwise run for free all day. A
  // guest is still held by the per-IP and all-guests totals, but a connected
  // account is counted only on its own key, so for it this ceiling is the
  // only bound. Past it the failure stays counted, and the error frame says
  // nothing of a refund.
  function uncount(user: string, day: string, kind: RunKind): boolean {
    const given = `refunds:${user}`;
    if (used(given, day) >= REFUNDS_PER_DAY) return false;
    const key = isAnon(user) ? `${user}:${kind}` : user;
    const entry = counts.get(key);
    if (!entry || entry.day !== day || entry.count <= 0) return false;
    counts.set(key, { day, count: entry.count - 1 });
    bump(given, day);
    return true;
  }
}

// The most failed runs one visitor (guest cookie or connected account) gets
// back in a day, every kind together; see `uncount`.
const REFUNDS_PER_DAY = 2;

// Gives a counted run's allowance back, at most once; true when it did.
type Refund = () => boolean;

// The failures that are ours, so the run does not cost the visitor a daily
// mixtape (inspector plan item 12): the model's provider refused or was busy,
// the curator ran out of time, Spotify's quota ran out or its sign-in failed.
// NOT refunded: `seed-unreadable` (the playlist they pointed at), `failed`
// (unclassified), a visitor's stop (no error frame at all), any cap refusal
// (nothing was counted), and `no-card` (2026-11-30): the curator ending
// without a card can be caused by the prompt itself (one that talks the model
// out of calling the card tool), so refunding it handed out paid runs for
// free. Even the refunded ones stop after REFUNDS_PER_DAY.
const REFUNDED: ReadonlySet<RunFailureCode> = new Set<RunFailureCode>([
  "curator-busy",
  "curator-offline",
  "deadline",
  "quota",
  "spotify-auth",
]);

function refundsRun(code: RunFailureCode): boolean {
  return REFUNDED.has(code);
}

// The most runs one guest can make in a day, every kind added up. The press
// cap is derived from this, so a guest's last save is never refused.
function guestTotal(limits: RunLimits): number {
  return RUN_KINDS.reduce((sum, kind) => sum + limits.guest[kind], 0);
}

export type { Refund };
export { makeRunCaps, guestTotal, refundsRun };
