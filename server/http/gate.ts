// The two doors a shared secret opens: the whole site (APP_SECRET, invite-only
// mode) and jam mode (JAM_INVITE). Each is off unless its variable is set.
//
// Neither says WHO somebody is — that is the session cookie's job
// (identity.ts). A door's cookie carries a hash of its secret, never the
// secret itself.

import crypto from "node:crypto";
import express, { Router } from "express";
import type { Request, Response } from "express";
import type { Config } from "../config.ts";
import { makeGateThrottle } from "../gateThrottle.ts";
import { JAM_COOKIE, jamAllowed, jamEnabled, jamInviteToken } from "../jamMode.ts";
import { readCookie, setCookie } from "./cookies.ts";
import { isApi } from "./errors.ts";

const GATE_COOKIE = "mixtape_gate";
const ONE_YEAR_S = 31_536_000;

const GATE_PAGE = `<!doctype html>
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>mixtape</title>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#111;font-family:system-ui">
<form method="post" action="/gate" style="display:grid;gap:12px;width:min(280px,80vw)">
<input type="password" name="secret" placeholder="secret key" autofocus
  style="padding:12px;border-radius:8px;border:1px solid #444;background:#1c1c1c;color:#eee;font-size:16px">
<button style="padding:12px;border-radius:8px;border:0;background:#eee;color:#111;font-size:16px">enter</button>
</form>`;

const sha256 = (text: string) => crypto.createHash("sha256").update(text).digest();
const sha256Hex = (text: string) => sha256(text).toString("hex");

// Compare two secrets in constant time. Over digests rather than the raw
// strings: the raw comparison has to give up early on a length mismatch, which
// tells a guesser with a stopwatch how long the secret is.
function sameSecret(a: string, b: string): boolean {
  return crypto.timingSafeEqual(sha256(a), sha256(b));
}

// The address a door sends its visitor on to: the same one, without the
// parameter that carried the secret. Leading slashes are collapsed because `GET
// //evil.example/x` has the path "//evil.example/x", and a Location that starts
// with "//" is another site — a link anyone holding the key could send around.
// Browsers read a backslash there as a slash.
function without(param: string, req: Request): string {
  const query = new URLSearchParams(req.originalUrl.split("?")[1]);
  query.delete(param);
  const rest = query.toString();
  return req.path.replace(/^[/\\]+/, "/") + (rest ? `?${rest}` : "");
}

export function makeGate(config: Config) {
  const router = Router();
  const gateToken = config.appSecret ? sha256Hex(config.appSecret) : null;
  const jamToken = jamInviteToken(config.jamInvite, sha256Hex);

  // The gate is checked before the daily caps start counting, so it is the one
  // surface where guessing would be free. This makes it cost something: three
  // free tries per IP, then a doubling wait (gateThrottle.ts). Every spelling
  // of a secret goes through it — the form and both kinds of link — or it is a
  // sign on the front door of a house with two.
  const throttle = makeGateThrottle({ maxAttempts: 3, windowMs: 10 * 60 * 1000, baseDelayMs: 1_000 });

  // One guess at a secret: "right", "wrong", or "refused" after the 429 has
  // been sent.
  function guess(req: Request, res: Response, tried: string, secret: string): "right" | "wrong" | "refused" {
    const ip = String(req.ip);
    const now = Date.now();
    const verdict = throttle.check(ip, now);
    if (!verdict.allowed) {
      const seconds = Math.max(1, Math.ceil(verdict.retryAfterMs / 1000));
      const line = `Too many attempts — wait ${seconds}s and try again.`;
      res.setHeader("Retry-After", String(seconds));
      if (isApi(req)) res.status(429).json({ error: line });
      else res.status(429).type("text/plain").send(line);
      return "refused";
    }
    if (!sameSecret(tried, secret)) {
      throttle.fail(ip, now);
      return "wrong";
    }
    throttle.succeed(ip, now);
    return "right";
  }

  if (gateToken) {
    const hasGateCookie = (req: Request) => {
      const value = readCookie(req, GATE_COOKIE);
      return value !== null && sameSecret(value, gateToken);
    };

    // urlencoded is mounted HERE and nowhere else. Globally, it would turn
    // every other POST into something a cross-origin HTML form could reach with
    // a parsed body; this is the only route that has ever wanted a form.
    router.post("/gate", express.urlencoded({ extended: false }), (req, res) => {
      // as it was typed: APP_SECRET is not trimmed either
      const tried = req.body?.secret;
      const answer = guess(req, res, typeof tried === "string" ? tried : "", config.appSecret);
      if (answer === "refused") return;
      if (answer === "wrong") return res.status(401).type("html").send(GATE_PAGE);
      setCookie(req, res, GATE_COOKIE, gateToken, ONE_YEAR_S);
      res.redirect("/");
    });

    router.use((req, res, next) => {
      // /callback is exempt: Spotify lands there mid-login, and the state check
      // (issued only by a gated /auth/login) already guards it.
      // /healthz is exempt in both spellings: a monitor configured with a
      // trailing slash is the same monitor, and an exact match would hand it
      // the password form forever.
      const healthPing = req.path === "/healthz" || req.path === "/healthz/";
      if (req.path === "/callback" || healthPing) return next();
      // The invite link carries the key (`/?key=…`): one tap sets the cookie
      // and lands on the app, so a guest never meets the password form. The key
      // leaves the address bar on every tap, not only the first.
      const key = req.method === "GET" && typeof req.query.key === "string" ? req.query.key : null;
      if (hasGateCookie(req)) return key === null ? next() : res.redirect(without("key", req));
      if (key !== null) {
        const answer = guess(req, res, key, config.appSecret);
        if (answer === "refused") return;
        if (answer === "right") {
          setCookie(req, res, GATE_COOKIE, gateToken, ONE_YEAR_S);
          return res.redirect(without("key", req));
        }
      }
      if (isApi(req)) {
        return res.status(401).json({ error: "Locked — reload the page and enter the secret key.", code: "locked" });
      }
      res.status(401).type("html").send(GATE_PAGE);
    });
  }

  // `/?jam=<JAM_INVITE>`: one visit sets the cookie jamMode.ts asks about.
  if (jamToken) {
    router.use((req, res, next) => {
      if (req.method !== "GET" || typeof req.query.jam !== "string") return next();
      const answer = guess(req, res, req.query.jam, String(config.jamInvite));
      if (answer === "refused") return;
      if (answer === "right") setCookie(req, res, JAM_COOKIE, jamToken, ONE_YEAR_S);
      // right or wrong, the guess leaves the address bar
      res.redirect(without("jam", req));
    });
  }

  return {
    router,
    jamAllowedFor: (req: Request): boolean =>
      jamAllowed(
        { everyone: jamEnabled(config.jamMode), token: jamToken, cookie: readCookie(req, JAM_COOKIE) },
        sameSecret
      ),
  };
}
