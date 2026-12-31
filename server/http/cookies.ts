import type { Request, Response } from "express";

export function readCookie(req: Request, name: string): string | null {
  const pair = String(req.headers.cookie || "")
    .split(/;\s*/)
    .find((c) => c.startsWith(`${name}=`));
  return pair ? pair.slice(name.length + 1) : null;
}

// One spelling for every cookie this server sets: hidden from page script, not
// sent on another site's POST, and HTTPS-only wherever HTTPS is in use.
//
// append, not setHeader: the login callback sets one cookie and clears another,
// and a second setHeader would silently drop the first.
export function setCookie(req: Request, res: Response, name: string, value: string, maxAgeSeconds: number): void {
  res.append(
    "Set-Cookie",
    `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}` + (req.secure ? "; Secure" : "")
  );
}

export function clearCookie(req: Request, res: Response, name: string): void {
  setCookie(req, res, name, "", 0);
}
