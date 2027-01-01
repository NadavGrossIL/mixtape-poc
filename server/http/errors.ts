// What a visitor gets when something goes wrong outside a route's own handling:
// one line that says so, and never a stack trace.

import type { NextFunction, Request, RequestHandler, Response } from "express";
import { errorStatus } from "../errors.ts";

// Is this answer read by code (JSON) or by a person (a page or a line of text)?
export const isApi = (req: Request) => req.path.startsWith("/api/") || req.path.startsWith("/auth/");

// Express 4 ignores the promise an async handler returns, so a throw inside one
// would leave the visitor waiting forever. This hands it to the error handler.
export function asyncRoute(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>
): RequestHandler {
  return (req, res, next) => {
    handler(req, res, next).catch(next);
  };
}

// The requests we refuse to read, by the `type` body-parser puts on its error.
const UNREADABLE: Record<string, string> = {
  "entity.too.large": "That request is too large.",
  "entity.parse.failed": "Malformed JSON body.",
};

function answerFor(err: unknown): { status: number; error: string; code: string } {
  const type = typeof err === "object" && err !== null && "type" in err ? String(err.type) : "";
  if (UNREADABLE[type]) return { status: 400, error: UNREADABLE[type], code: "invalid" };
  // Express and body-parser mark a request they could not read with a 4xx
  // status: a malformed address, a charset nobody has.
  const status = errorStatus(err);
  if (status && status >= 400 && status < 500) return { status, error: "That request could not be read.", code: "invalid" };
  return { status: 500, error: "Something broke on our side.", code: "failed" };
}

// The last middleware. Four parameters, always: Express tells an error handler
// apart by its arity.
export function makeErrorHandler(countError: () => void) {
  return (err: unknown, req: Request, res: Response, _next: NextFunction): void => {
    const { status, error, code } = answerFor(err);
    if (status === 500) {
      countError();
      console.error(`[http] ${req.method} ${req.path} failed:`, err instanceof Error ? err.stack : String(err));
    }
    // Too late for a status line. Cut the connection, so the reader sees a
    // stream that dropped and not one that finished.
    if (res.headersSent) return void res.destroy();
    if (isApi(req)) res.status(status).json({ error, code });
    else res.status(status).type("text/plain").send(error);
  };
}
