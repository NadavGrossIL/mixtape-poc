// Decisions the save and run catch blocks make about a failure, kept out
// of React so they are unit-tested under Node (server/test/failures.test.ts).

// ── saving ──
//
// Spotify's app-wide daily quota on /api/playlist. The save stream's `error`
// carries `code: "quota"` since 2026-11-29 (server/failureCode.ts); an older
// server sent only this wording, so a prefix still marks it (messages.ts
// saveNotice), and a reworded "— try again tomorrow" tail still matches.
export const SAVE_QUOTA_PREFIX = "Spotify's daily limit for this app is used up";

// ── the connection ──
//
// A fetch that never reached the server rejects with a TypeError in the
// browser's own words: the visitor's connection, not a fault of ours. Matched
// by message, because a bug in our code (reading a property of null) is a
// TypeError too. A stream that breaks midway is not this: readSSE calls it
// dropped (sse.ts).
const NETWORK_MESSAGE = /failed to fetch|load failed|networkerror|network connection was lost/i;

export function isNetworkFailure(e: unknown, online: boolean | undefined): boolean {
  if (online === false) return true;
  return e instanceof TypeError && NETWORK_MESSAGE.test(e.message);
}
