// The requests being answered right now, so a redeploy can wait for them
// (index.ts, drain.ts): a save that is cut off leaves an empty playlist behind,
// and a run that is cut off was already counted against its visitor.

import type { NextFunction, Request, Response } from "express";

export function makeInFlight() {
  const open = new Set<Response>();
  const working = new Set<Response>();
  return {
    // The first middleware, so every request is in the set. "close" follows a
    // normal end as well as a dropped connection, so it can't drift.
    track(_req: Request, res: Response, next: NextFunction): void {
      open.add(res);
      res.once("close", () => open.delete(res));
      next();
    },
    // Don't wait for this one. Only the owner's log tail asks: it never ends on
    // its own, and would hold every redeploy for the full ceiling.
    release: (res: Response): void => void open.delete(res),
    // This work goes on when its visitor closes the page, so it is waited for
    // until it ends, not only while the connection is open.
    async until<T>(res: Response, work: Promise<T>): Promise<T> {
      working.add(res);
      try {
        return await work;
      } finally {
        working.delete(res);
      }
    },
    size: () => new Set([...open, ...working]).size,
  };
}
