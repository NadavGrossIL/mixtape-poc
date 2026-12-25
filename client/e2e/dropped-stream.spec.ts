// A run's stream that stops midway with no `done` and no `error` (a redeploy,
// a proxy closing the connection): the songs already written stay on screen,
// the visitor is told what happened, and can try again.
//
// No server runs here. Vite proxies /api and /auth to port 8888, where a real
// one may be listening, and a request that got through would be a paid run —
// so every call is answered below or aborted.

import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

const sse = (events: { event: string; data?: unknown }[]) =>
  events.map((e) => `event: ${e.event}\ndata: ${JSON.stringify(e.data ?? {})}\n\n`).join("");

const SONGS = [
  { index: 0, artist: "Artist One", title: "First Song" },
  { index: 1, artist: "Artist Two", title: "Second Song" },
  { index: 2, artist: "Artist Three", title: "Third Song" },
];
const PROMPT = "late night drive";
const DROPPED = sse([
  { event: "curating", data: { prompt: PROMPT } },
  { event: "search", data: { id: 1, query: "night drive synth", at: 5 } },
  ...SONGS.map((data) => ({ event: "track", data })),
]);
// a real run, whole (server/mockRuns.ts says what it is), for the second try
const recorded = JSON.parse(readFileSync(new URL("../../server/mock/generate.json", import.meta.url), "utf8"));
const WHOLE = sse(recorded.events);
const CARD = recorded.events.at(-1).data.card as { title: string };

test("a stream that drops midway keeps its songs, says so, and can be tried again", async ({ page }) => {
  const prompts: string[] = [];
  await page.route(
    (url) => /^\/(api|auth|callback)(\/|$)/.test(url.pathname) || url.hostname !== "127.0.0.1",
    (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === "/auth/status") {
        return route.fulfill({ json: { loggedIn: false, owner: false, name: null, jamMode: false } });
      }
      if (pathname === "/api/generate/stream") {
        prompts.push(route.request().postDataJSON().prompt);
        return route.fulfill({
          contentType: "text/event-stream",
          body: prompts.length === 1 ? DROPPED : WHOLE,
        });
      }
      return route.abort();
    }
  );

  await page.goto("/");
  await page.getByRole("textbox").first().fill(PROMPT);
  await page.getByRole("textbox").first().press("Enter");

  // by class: the live region repeats the notice's words off screen, and the
  // sleeve is aria-hidden, so neither can be told apart by text or role
  const notice = page.locator(".run-notice");
  await expect(notice).toContainText("The connection dropped mid-run.");
  await expect(notice).toBeVisible();
  const songs = page.locator(".sleeve-song");
  await expect(songs).toHaveCount(SONGS.length);
  for (const [i, song] of SONGS.entries()) {
    await expect(songs.nth(i)).toBeVisible();
    await expect(songs.nth(i)).toContainText(song.title);
    await expect(songs.nth(i)).toContainText(song.artist);
  }

  await page.getByRole("button", { name: "TRY AGAIN" }).click();
  await expect(page.getByRole("heading", { name: CARD.title })).toBeVisible();
  await expect(notice).toHaveCount(0);
  expect(prompts).toEqual([PROMPT, PROMPT]);
});
