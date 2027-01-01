// The counter behind the daily cap on saves (pressCaps.ts has the limits and
// the words). Pure, so it can be tested without a server. Curator runs are
// counted by runCaps.ts.
//
// In memory, so a redeploy starts the day again. At this scale that is fine.
//
// Connected accounts get a per-account cap. Guests are cheap to mint, so a
// guest is capped three ways: per guest cookie, per IP, and all guests
// together — the last one is what actually bounds the day.

import { isAnon } from "./session.ts";

interface CapLimits {
  perAccount: number;
  perGuest: number;
  perIp: number;
  allGuests: number;
}

const GUEST_TOTAL_KEY = "guests:all";

function makeCaps(limits: CapLimits) {
  const counts = new Map<string, { day: string; count: number }>();

  const under = (key: string, cap: number, day: string) => {
    const entry = counts.get(key);
    return !entry || entry.day !== day || entry.count < cap;
  };
  const bump = (key: string, day: string) => {
    const entry = counts.get(key);
    if (entry && entry.day === day) entry.count += 1;
    else counts.set(key, { day, count: 1 });
  };

  return {
    // Counting is a separate call, so a refused request never uses up a slot.
    refused(user: string, ip: string, day: string): boolean {
      if (!isAnon(user)) return !under(user, limits.perAccount, day);
      return (
        !under(user, limits.perGuest, day) ||
        !under(`ip:${ip}`, limits.perIp, day) ||
        !under(GUEST_TOTAL_KEY, limits.allGuests, day)
      );
    },
    count(user: string, ip: string, day: string) {
      bump(user, day);
      if (isAnon(user)) {
        bump(`ip:${ip}`, day);
        bump(GUEST_TOTAL_KEY, day);
      }
    },
    // Only the total that all guests share. The guest's own count and the IP's
    // stay, so somebody who keeps pressing still comes to an end.
    giveBack(user: string, day: string) {
      const all = counts.get(GUEST_TOTAL_KEY);
      if (isAnon(user) && all?.day === day && all.count > 0) all.count -= 1;
    },
  };
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export { makeCaps, today };
// pressCaps.ts derives its limits from these, so it needs the same shape.
// Exported rather than re-declared there: one form, one place to change it.
export type { CapLimits };
