// A run's stream that stops midway with no `done` and no `error` (a redeploy,
// a proxy closing the connection): the songs already written stay on screen,
// the visitor is told what happened, and can try again.

import { expect, test } from "@playwright/test";
import { ask, CARD, RUN, serve, stream } from "./helpers.ts";

const SONGS = [
  { index: 0, artist: "Artist One", title: "First Song" },
  { index: 1, artist: "Artist Two", title: "Second Song" },
  { index: 2, artist: "Artist Three", title: "Third Song" },
];
const PROMPT = "late night drive";
const DROPPED = [
  { event: "curating", data: { prompt: PROMPT } },
  { event: "search", data: { id: 1, query: "night drive synth", at: 5 } },
  ...SONGS.map((data) => ({ event: "track", data })),
];

test("a stream that drops midway keeps its songs, says so, and can be tried again", async ({ page }) => {
  const prompts: string[] = [];
  await serve(page, {
    "/api/generate/stream": (route) => {
      prompts.push(route.request().postDataJSON().prompt);
      return route.fulfill(stream(prompts.length === 1 ? DROPPED : RUN));
    },
  });

  await page.goto("/");
  await ask(page, PROMPT);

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
