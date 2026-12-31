// What every request passes through before any route: the security headers, the
// body parser, and the rule that keeps other sites' pages from driving the
// state-changing POSTs.

import express from "express";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { allowedOriginsFromUrls, originAllowed } from "../httpOrigin.ts";

// By hand rather than helmet: this is a handful of setHeader calls anyone can
// read, and the policy below has to be written against this app either way.
//
// The CSP is written against what the built client actually loads — grep
// before narrowing any of these:
//   script-src 'self'   — Vite emits external module scripts, no inline ones.
//   style-src …unsafe-inline — client/index.html has an inline <style> for the
//     pre-paint colour, React inlines element styles, and the gate page
//     (gate.ts) is all style attributes. Google Fonts serves the stylesheet.
//   img-src data: + *.scdn.co — album art comes from Spotify's CDN at runtime;
//     some inline SVG is data:.
//   connect-src + PostHog — client/src/analytics.ts sends events to PostHog's
//     ingestion host and reads the project's settings from its *-assets host.
//     EU and US both, so switching region is a build variable, not a CSP edit.
//   worker-src blob: — posthog-js compresses in a blob: worker.
//   frame-src 'none' — nothing on the page is framed.
// In dev none of this reaches the page: Vite serves the client on :5173 and
// only proxies the API here, so these headers ride the JSON and SSE responses.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: https://*.scdn.co",
  "connect-src 'self' https://eu.i.posthog.com https://us.i.posthog.com https://eu-assets.i.posthog.com https://us-assets.i.posthog.com",
  "worker-src 'self' blob:",
  "frame-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

export function securityHeaders(req: Request, res: Response, next: NextFunction): void {
  res.setHeader("Content-Security-Policy", CSP);
  res.setHeader("X-Content-Type-Options", "nosniff");
  // frame-ancestors already says this to modern browsers; the header is for
  // the ones that don't read CSP, and it costs nothing.
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  // Only over TLS. The spec ignores it on plain HTTP, but a developer's browser
  // pinned to https://127.0.0.1:8888 by anything that honoured it is a bad
  // afternoon for no gain.
  if (req.secure) {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
}

// 32kb, not body-parser's 100kb default. Nothing this app accepts is large —
// the biggest legitimate body is an 8-track card being refined — and the cost
// of a big one is not the parse, it is downstream: the curator's message array
// only grows, so an oversized card is re-sent as input on every turn of the
// agent loop. A 100kb card is roughly 200k input tokens for one request, paid
// for by us, from an unauthenticated caller. The per-field caps in the routes
// are the same argument at finer grain.
//
// The second handler turns the parser's two expected errors into a JSON 400.
// Four parameters, always: Express tells an error handler apart by its arity.
export const jsonBody = [
  express.json({ limit: "32kb" }),
  (err: unknown, _req: Request, res: Response, next: NextFunction) => {
    const type = typeof err === "object" && err !== null && "type" in err ? err.type : undefined;
    if (type === "entity.too.large") {
      return res.status(400).json({ error: "That request is too large.", code: "invalid" });
    }
    if (type === "entity.parse.failed") {
      return res.status(400).json({ error: "Malformed JSON body.", code: "invalid" });
    }
    next(err);
  },
];

// Goes on every state-changing POST. Without it, a plain <form> on someone
// else's page could drive any of them — no preflight, no CORS check, and
// SameSite=Lax buys nothing because none of them needs an existing session
// (a guest cookie is minted for whoever asks). The rule and its trade-offs
// live in httpOrigin.ts; this is the wiring and the 403.
//
// `clientUrl` is allowed because the Vite dev server is a genuinely different
// origin from this one. Deployed, it names this same host and adds nothing.
export function makeSameOriginOnly(clientUrl: string): RequestHandler {
  const extraAllowed = allowedOriginsFromUrls([clientUrl]);
  return (req, res, next) => {
    const ok = originAllowed({
      origin: req.headers.origin,
      secFetchSite: req.get("sec-fetch-site"),
      host: req.headers.host,
      // req.protocol honours X-Forwarded-Proto because `trust proxy` is on
      proto: req.protocol,
      extraAllowed,
    });
    if (ok) return next();
    console.warn(
      `[origin] refused ${req.method} ${req.path} from ${JSON.stringify(String(req.headers.origin))}`
    );
    res.status(403).json({ error: "Cross-site request refused.", code: "cross-site" });
  };
}
