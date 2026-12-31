// What the environment means: above all, which hosts count as reachable from
// outside, because that decides whether the owner's pages fail open or closed.

import test from "node:test";
import assert from "node:assert/strict";
import { bootLines, readConfig } from "../config.ts";

const read = (env: Record<string, string> = {}) => readConfig(env, "/beside/the/code");

test("a fresh clone is local: loopback, default port, data beside the code", () => {
  const c = read();
  assert.deepEqual(
    [c.host, c.port, c.clientUrl, c.deployed, c.dataDir],
    ["127.0.0.1", 8888, "http://127.0.0.1:5173", false, "/beside/the/code"]
  );
  assert.equal(read({ PORT: "3000", DATA_DIR: "/data" }).port, 3000);
  assert.equal(read({ DATA_DIR: "/data" }).dataDir, "/data");
});

test("any one sign that others can reach this host makes it deployed", () => {
  const signs: Record<string, string>[] = [
    { DEPLOYED: "1" },
    { HOST: "0.0.0.0" },
    { APP_SECRET: "a door code" },
    { CLIENT_URL: "https://mixtape.example" },
  ];
  for (const env of signs) assert.equal(read(env).deployed, true, JSON.stringify(env));
  assert.equal(read({ CLIENT_URL: "http://localhost:5173" }).deployed, false);
});

test("sessions are signed with SESSION_SECRET, and the fallbacks are named", () => {
  const all = { SESSION_SECRET: "s", APP_SECRET: "a", SPOTIFY_CLIENT_SECRET: "c" };
  const from = (env: Record<string, string>) => [read(env).sessionKeyFrom, read(env).sessionKey];
  assert.deepEqual(from(all), ["SESSION_SECRET", "s"]);
  assert.deepEqual(from({ ...all, SESSION_SECRET: "" }), ["APP_SECRET", "a"]);
  assert.deepEqual(from({ SPOTIFY_CLIENT_SECRET: "c" }), ["SPOTIFY_CLIENT_SECRET", "c"]);
  // nothing set: a new random key each boot, never a constant anyone could know
  assert.equal(read().sessionKeyFrom, "random");
  assert.notEqual(read().sessionKey, read().sessionKey);
});

const well = { spotifyCredentials: true, ownerAccount: true, hostAccount: true, anthropicKey: true };
const says = (env: Record<string, string>, facts = well) => bootLines(read(env), facts).map((l) => `${l.level} ${l.line}`).join("\n");

test("a complete deployment boots with one line, and it is not a warning", () => {
  assert.match(says({ DEPLOYED: "1", SESSION_SECRET: "s" }), /^log \[config\] APP_SECRET is unset — public mode/);
  assert.equal(says({ DEPLOYED: "1", SESSION_SECRET: "s", APP_SECRET: "a" }), "");
});

test("each missing piece is named at boot, by the variable to set", () => {
  assert.match(says({}, { ...well, spotifyCredentials: false }), /warn .*SPOTIFY_CLIENT_ID/s);
  assert.match(says({}, { ...well, anthropicKey: false }), /warn .*ANTHROPIC_API_KEY/s);
  assert.match(says({}, { ...well, hostAccount: false }), /warn .*SPOTIFY_HOST_REFRESH_TOKEN/s);
  assert.match(says({ JAM_INVITE: "short" }), /warn .*JAM_INVITE is shorter than/s);
  const deployed = says({ DEPLOYED: "1" }, { ...well, ownerAccount: false });
  assert.match(deployed, /warn .*SPOTIFY_REFRESH_TOKEN is unset on a deployed host/s);
  assert.match(deployed, /warn .*SESSION_SECRET is unset on a deployed host/s);
});

test("a local clone is not nagged about deployment settings", () => {
  assert.equal(says({}), "");
});
