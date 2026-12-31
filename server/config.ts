// What the server reads from its environment, once, in one place.
//
// Pure: readConfig takes the environment and returns facts, bootLines takes
// facts and returns the [config] lines; index.ts does the printing. Not here:
// the keys spotify.ts and curator.ts read where they use them, and the daily
// limits (runCaps.ts runLimitsFrom).

import crypto from "node:crypto";
import { isRemoteUrl } from "./httpOrigin.ts";
import { MIN_INVITE } from "./jamMode.ts";

type Env = Record<string, string | undefined>;

export type Config = ReturnType<typeof readConfig>;

// `beside`: where the data files go without a DATA_DIR, next to the code.
export function readConfig(env: Env, beside: string) {
  // The host injects PORT in production (Railway, Render), and HOST must be
  // 0.0.0.0 there so the platform's router can reach the container. The
  // loopback default keeps local dev invisible to the network.
  const port = Number(env.PORT) || 8888;
  const host = env.HOST || "127.0.0.1";
  // 127.0.0.1, not localhost: client/vite.config.ts binds 127.0.0.1, and
  // /callback sets the session cookie on whichever host the browser used to
  // reach the server. With a localhost default the cookie landed on 127.0.0.1
  // and the redirect went to localhost, where the browser can't see it — a dev
  // login that "worked" and left you logged out.
  const clientUrl = env.CLIENT_URL || "http://127.0.0.1:5173";
  const appSecret = env.APP_SECRET || "";

  // "Is this process reachable from off the machine?" — the one bit that
  // decides how the owner gate fails (http/identity.ts) and which warnings
  // are printed below.
  //
  // It used to be `host !== "127.0.0.1"` alone, which is right for Railway and
  // wrong for the other real deployment: nginx or Caddy on a box, proxying to
  // an app bound to loopback. That host is on the internet, the bind says
  // otherwise, and /api/logs would have served every visitor's prompts to
  // anyone with the URL. So the bind is one signal among several, and any of
  // them is enough: an explicit DEPLOYED=1, a non-loopback bind, an APP_SECRET
  // (nobody sets a shared entry key for a server only they can reach), or a
  // CLIENT_URL that names somewhere other than this machine. Every one of them
  // is absent in `npm run dev` with no .env, so local dev stays permissive.
  const deployed =
    env.DEPLOYED === "1" || host !== "127.0.0.1" || Boolean(appSecret) || isRemoteUrl(clientUrl);

  // SESSION_SECRET is the signing key, and it exists so this key is nobody
  // else's key. The chain below it is a fallback for deployments that predate
  // the variable, not a design: APP_SECRET is a shared door code, and in public
  // mode (no APP_SECRET, how this is actually deployed) the chain reaches
  // SPOTIFY_CLIENT_SECRET, one value doing two jobs — rotating the Spotify
  // credential logs every user out, and a leak of either forges the other.
  // Local dev with none of them set falls through to a random key per boot,
  // which only means a new login after a restart.
  const [sessionKeyFrom, sessionKey] = env.SESSION_SECRET
    ? (["SESSION_SECRET", env.SESSION_SECRET] as const)
    : appSecret
      ? (["APP_SECRET", appSecret] as const)
      : env.SPOTIFY_CLIENT_SECRET
        ? (["SPOTIFY_CLIENT_SECRET", env.SPOTIFY_CLIENT_SECRET] as const)
        : (["random", crypto.randomBytes(32).toString("hex")] as const);

  return {
    port,
    host,
    clientUrl,
    deployed,
    appSecret,
    sessionKey,
    sessionKeyFrom,
    jamMode: env.JAM_MODE,
    jamInvite: env.JAM_INVITE,
    // the host's volume when there is one; metrics.ts says what no volume costs
    dataDir: env.DATA_DIR || beside,
  };
}

// What the credentials say at boot, asked of the modules that own them.
type Facts = {
  spotifyCredentials: boolean;
  ownerAccount: boolean;
  hostAccount: boolean;
  anthropicKey: boolean;
};

// Warn, never crash: a half-configured server still serves the page, and says
// here what will not work.
export function bootLines(config: Config, facts: Facts): { level: "log" | "warn"; line: string }[] {
  const lines: { level: "log" | "warn"; line: string }[] = [];
  const warn = (line: string) => lines.push({ level: "warn", line });

  if (!facts.spotifyCredentials) {
    warn(
      "\n[config] SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET are missing or still " +
        "placeholders.\n[config] Copy server/.env.example to server/.env and fill in " +
        "your Spotify app credentials.\n[config] The server will run, but Spotify " +
        "login and search will fail until then.\n"
    );
  }
  if (!facts.hostAccount && facts.ownerAccount) {
    warn(
      "[config] SPOTIFY_HOST_REFRESH_TOKEN is unset — mixtapes will be pressed " +
        "into the OWNER's Spotify account (public). Set up the Mixtape host " +
        "account before sharing widely; see README → Sharing."
    );
  }
  if (!facts.anthropicKey) {
    warn(
      "[config] ANTHROPIC_API_KEY is missing or still a placeholder.\n" +
        "[config] Fill it in server/.env — /api/generate will fail until then.\n"
    );
  }
  if (config.jamInvite && config.jamInvite.length < MIN_INVITE) {
    warn(`[config] JAM_INVITE is shorter than ${MIN_INVITE} characters — ignored, jam invite links are off`);
  }
  if (!config.deployed) return lines;

  if (!facts.ownerAccount) {
    warn(
      "[config] SPOTIFY_REFRESH_TOKEN is unset on a deployed host — the " +
        "owner-only routes (/api/logs, /api/usage, /api/metrics, /api/runs) are closed to " +
        "EVERYONE, including you, until it is set. See README → Deploy."
    );
  }
  if (!config.appSecret) {
    // Public mode. The door is open on purpose; what bounds the Anthropic
    // spend and the shared Spotify quota is the daily caps, not a key.
    lines.push({
      level: "log",
      line:
        "[config] APP_SECRET is unset — public mode. Spend is bounded by the " +
        "daily caps (GUEST_TOTAL_DAILY_CAP and friends); set APP_SECRET to go " +
        "back to invite-only.",
    });
  }
  if (config.sessionKeyFrom !== "SESSION_SECRET") {
    const exposure = {
      APP_SECRET: "APP_SECRET (the shared door code is also signing sessions)",
      SPOTIFY_CLIENT_SECRET: "SPOTIFY_CLIENT_SECRET (one credential doing two jobs)",
      random: "a per-boot random key (every redeploy logs every user out)",
    }[config.sessionKeyFrom];
    warn(
      `[config] SESSION_SECRET is unset on a deployed host — sessions are signed ` +
        `with ${exposure}. Set SESSION_SECRET (README → Deploy).`
    );
  }
  return lines;
}
