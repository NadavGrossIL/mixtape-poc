// What every browser test needs: the page with no server behind it.
//
// Vite proxies /api and /auth to port 8888, where a real server may be
// listening, and a request that got through would be a paid run. So every call
// is answered by the test or aborted, and so is every other host.

import { readFileSync } from "node:fs";
import { expect, type Page, type Route } from "@playwright/test";

type Event = { event: string; data?: unknown };

export const sse = (events: Event[]) =>
  events.map((e) => `event: ${e.event}\ndata: ${JSON.stringify(e.data ?? {})}\n\n`).join("");

export const stream = (events: Event[]) => ({ contentType: "text/event-stream", body: sse(events) });

// Real runs, whole (server/mockRuns.ts says what they are).
const recording = (name: string): { events: Event[] } =>
  JSON.parse(readFileSync(new URL(`../../server/mock/${name}.json`, import.meta.url), "utf8"));
export const RUN = recording("generate").events;
export const REFINE = recording("refine").events;
type Card = { title: string; vibe: string; tracks: { artist: string; title: string; spotifyUri: string }[] };
export const CARD = (RUN.at(-1)!.data as { card: Card }).card;
// the generate run, its card changed by `patch`
export const runWith = (patch: object): Event[] => [
  ...RUN.slice(0, -1),
  { event: "done", data: { ...(RUN.at(-1)!.data as object), card: { ...CARD, ...patch } } },
];

type Answer = (route: Route, url: URL) => unknown;

// `answers` by path, exact, or a prefix when it ends in "/". A guest visitor
// unless "/auth/status" says otherwise.
export async function serve(page: Page, answers: Record<string, Answer>): Promise<void> {
  const all: Record<string, Answer> = {
    "/auth/status": (route) => route.fulfill({ json: { loggedIn: false, owner: false, name: null, jamMode: false } }),
    ...answers,
  };
  await page.route(
    (url) => /^\/(api|auth|callback)(\/|$)/.test(url.pathname) || url.hostname !== "127.0.0.1",
    (route) => {
      const url = new URL(route.request().url());
      if (url.hostname !== "127.0.0.1") return route.abort();
      const path = Object.keys(all).find((p) => (p.endsWith("/") ? url.pathname.startsWith(p) : p === url.pathname));
      return path ? all[path]!(route, url) : route.abort();
    }
  );
}

export async function ask(page: Page, prompt: string): Promise<void> {
  await page.getByRole("textbox").first().fill(prompt);
  await page.getByRole("textbox").first().press("Enter");
}

// By keyboard, the first song goes down one place. dnd-kit ignores an arrow key
// until it has measured the rows, and nothing on the page says when it has, so
// the key is pressed again if the song did not move.
export async function moveFirstSongDown(page: Page): Promise<void> {
  const heard = page.locator("[id^=DndLiveRegion]");
  await page.locator(".track-title a").first().press("Space");
  await expect(heard).toContainText("song 1 of");
  await expect(async () => {
    await page.keyboard.press("ArrowDown");
    await expect(heard).toContainText("song 2 of", { timeout: 1000 });
  }).toPass();
  await page.keyboard.press("Space");
}
