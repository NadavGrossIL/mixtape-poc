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
// A fetch that never reached the server, or a stream whose connection died,
// rejects with a TypeError whose message is the browser's own ("Failed to
// fetch", "Load failed", "NetworkError when attempting to fetch resource.",
// "network error"). Shown under "the curator dropped the needle — that's on
// us" it blamed us and printed browser jargon for what is the visitor's wifi.
// Matched by message, not by TypeError alone: a bug in our own code (reading
// a property of null) is a TypeError too, and that one IS on us.
const NETWORK_MESSAGE =
  /failed to fetch|load failed|networkerror|network error|network connection was lost|error in body stream/i;

export function isNetworkFailure(e: unknown, online: boolean | undefined): boolean {
  if (online === false) return true;
  return e instanceof TypeError && NETWORK_MESSAGE.test(e.message);
}
