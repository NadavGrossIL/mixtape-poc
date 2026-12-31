// The built client. In dev the Vite server serves the page and proxies /api,
// /auth and /callback here; deployed, Express serves it itself, so everything
// stays same-origin (no CORS, relative fetches keep working).

import fs from "node:fs";
import path from "node:path";
import express, { Router } from "express";
import type { AppContext } from "../app.ts";
import { shareMeta, withShareMeta } from "../shares.ts";
import { sharedMixtape } from "./shared.ts";

const CLIENT_DIST = path.join(import.meta.dirname, "..", "..", "client", "dist");

export function clientRoutes(ctx: AppContext): Router {
  const router = Router();
  const indexFile = path.join(CLIENT_DIST, "index.html");
  if (!fs.existsSync(indexFile)) return router;
  const indexHtml = fs.readFileSync(indexFile, "utf8");

  // The share page: the same app, with index.html's title and link-preview tags
  // rewritten for this mixtape, because crawlers don't run JS.
  router.get("/m/:id", (req, res) => {
    const mixtape = sharedMixtape(req.params.id, ctx);
    res.setHeader("Cache-Control", "no-cache");
    if (!mixtape) return res.status(404).type("html").send(indexHtml);
    const url = `${req.protocol}://${req.get("host")}/m/${mixtape.id}`;
    res.type("html").send(withShareMeta(indexHtml, shareMeta(mixtape), url));
  });

  router.use(express.static(CLIENT_DIST));
  router.get("*", (_req, res) => res.sendFile(indexFile));
  return router;
}
