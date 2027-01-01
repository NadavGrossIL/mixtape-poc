// One stable, machine-readable cause per failure, sent as `code` beside the
// human line the routes already send (`message` on a stream's `error` event,
// `error` in a refused JSON response). The browser picks its one cause and
// one action from the code instead of matching on prose.
//
// Pure: it reads the error's shape (errors.ts) and the outage verdict
// (outage.ts) the route already computed. ADR 0003: thin route, pure module.

import { errorStatus, isQuotaError } from "./errors.ts";
import type { Classified } from "./outage.ts";
import type { Phase } from "./runTrace.ts";

// The stream's `error` event on /api/generate/stream and /api/adjust/stream.
//   quota            Spotify's daily quota for the app is used up (breaker open)
//   curator-offline  Anthropic refused the key, the account cannot pay, or the
//                    model is gone: a person has to fix it
//   curator-busy     Anthropic is rate-limiting or overloaded
//   deadline         the run went past its time limit
//   no-card          the curator ended without a card the check accepted
//   seed-unreadable  the "in the spirit of" playlist is empty, or not one that
//                    Spotify lets this app read
//   spotify-auth     Spotify refused one of the app's own logins: the owner's or
//                    the Mixtape account's
//   failed           anything else
type RunFailureCode =
  | "quota"
  | "curator-offline"
  | "curator-busy"
  | "deadline"
  | "no-card"
  | "seed-unreadable"
  | "spotify-auth"
  | "failed";

function codeProp(err: unknown): unknown {
  return typeof err === "object" && err !== null && "code" in err ? (err as { code: unknown }).code : undefined;
}

// `upstream` is outages.note's verdict for this error; `phase` is where the
// run was when it failed; `ownLogin` is true when the run reads the starting
// playlist with the visitor's own Spotify login.
function runFailureCode(err: unknown, upstream: Classified, phase: Phase, ownLogin = false): RunFailureCode {
  if (isQuotaError(err)) return "quota";
  if (upstream.persistent) return "curator-offline";
  if (upstream.kind === "anthropic-busy") return "curator-busy";
  // set where the run ends (lc/curator-lc.ts); other errors' `code`s
  // (ECONNRESET and the like) are not ours and fall through
  const code = codeProp(err);
  if (code === "deadline") return "deadline";
  if (code === "no-card") return "no-card";
  if (errorStatus(err) === 401) return phase === "seed" && ownLogin ? "seed-unreadable" : "spotify-auth";
  // a bad id, one that is off limits, or none such. Spotify being down is not
  // the playlist's fault
  if (phase === "seed" && [400, 403, 404].includes(errorStatus(err) ?? 0)) return "seed-unreadable";
  return "failed";
}

// /api/playlist's failure. `quota` and `spotify-auth` are the two the route
// already words on their own; everything else is one generic line.
type SaveFailureCode = "quota" | "spotify-auth" | "save-failed";

function saveFailureCode(err: unknown): SaveFailureCode {
  if (isQuotaError(err)) return "quota";
  if (errorStatus(err) === 401) return "spotify-auth";
  return "save-failed";
}

// Whether a failed save left a playlist behind, from what the route saw: the
// last progress step spotify.ts createPlaylist announced, whether it returned at
// all, and the error. Undefined when nobody knows: the create request was sent and
// never answered, so there may be one.
//   none       no playlist: Spotify refused to make one, or was never asked
//   discarded  a playlist was created in the Mixtape account, adding the songs
//              failed, and spotify.ts then tried to delete it (unfollow). That
//              cleanup's result is only logged — createPlaylist does not report
//              it, nor the playlist's id or link — so it cannot be confirmed
//              here. It was never followed into the visitor's library.
//   exists     createPlaylist returned: the playlist is there, with its link
//              (and the route says whether it was already followed in)
type PlaylistLeft = "none" | "discarded" | "exists";

function playlistLeft(lastStep: string | null, created: boolean, err: unknown): PlaylistLeft | undefined {
  if (created) return "exists";
  // "adding" is announced only after Spotify answered the create request
  if (lastStep === "adding") return "discarded";
  // a refusal has a status, a request that was given up on has none
  return lastStep === "creating" && errorStatus(err) === undefined ? undefined : "none";
}

export type { RunFailureCode, SaveFailureCode, PlaylistLeft };
export { runFailureCode, saveFailureCode, playlistLeft };
