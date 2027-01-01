// Saving the card to Spotify: what is sent, and what the visitor is told when
// it doesn't work.

import { expect, test, type Page, type Route } from "@playwright/test";
import { ask, CARD, moveFirstSongDown, REFINE, RUN, runWith, serve, stream } from "./helpers.ts";

const PLAYLIST = "https://open.spotify.com/playlist/37i9dQZF1DX4sWSpwq3LiO";
const saved = (route: Route) =>
  route.fulfill(stream([{ event: "creating" }, { event: "done", data: { playlistUrl: PLAYLIST, saved: false } }]));
const playRun = (route: Route) => route.fulfill(stream(RUN));

const saveButton = (page: Page) => page.locator(".save-dock button");
const retryButton = (page: Page) => page.getByRole("button", { name: "Try saving again" });
const notice = (page: Page) => page.locator(".save-notice");
const openLink = (page: Page) => page.getByRole("link", { name: "OPEN IN SPOTIFY" });

async function make(page: Page) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await ask(page, "late night drive");
  await expect(page.getByRole("heading", { name: CARD.title })).toBeVisible();
}

test("a save sends the songs found on Spotify, in the order on screen, and the card without its prompt", async ({ page }) => {
  const [first, second, third, ...rest] = CARD.tracks;
  const notFound = { ...third!, resolved: false, spotifyUri: null };
  const sent: unknown[] = [];
  await serve(page, {
    "/api/generate/stream": (route) => route.fulfill(stream(runWith({ tracks: [first, second, notFound, ...rest] }))),
    "/api/playlist": (route) => {
      sent.push(route.request().postDataJSON());
      return saved(route);
    },
  });
  await make(page);
  await moveFirstSongDown(page);
  await expect(page.locator(".track-row").nth(1)).toContainText(first!.title);

  await saveButton(page).click();

  await expect(openLink(page)).toBeVisible();
  expect(sent).toEqual([
    {
      title: CARD.title,
      vibe: CARD.vibe,
      uris: [second!, first!, ...rest].map((t) => t.spotifyUri),
      card: { ...CARD, tracks: [second, first, notFound, ...rest], prompt: undefined },
    },
  ]);
});

test("the day's limit on saves is said, with nothing to try again", async ({ page }) => {
  await serve(page, {
    "/api/generate/stream": playRun,
    "/api/playlist": (route) => route.fulfill({ status: 429, json: { error: "too many", code: "cap-save" } }),
  });
  await make(page);
  await saveButton(page).click();

  await expect(notice(page)).toContainText("No more playlists can be saved today.");
  await expect(retryButton(page)).toHaveCount(0);
});

test("a failed save is about the card it failed on: trying again waits for a refine, and the new card starts clean", async ({ page }) => {
  let landRefine = () => {};
  const refineLands = new Promise<void>((land) => (landRefine = land));
  const uris: string[][] = [];
  await serve(page, {
    "/api/generate/stream": playRun,
    "/api/adjust/stream": async (route) => {
      await refineLands;
      await route.fulfill(stream(REFINE));
    },
    "/api/playlist": (route) => {
      uris.push(route.request().postDataJSON().uris);
      return uris.length > 1
        ? saved(route)
        : route.fulfill({ status: 500, json: { error: "x", code: "save-failed", playlist: "none" } });
    },
  });
  await make(page);
  await saveButton(page).click();
  await expect(retryButton(page)).toBeEnabled();

  await page.getByRole("textbox").fill("more brass");
  await page.getByRole("button", { name: "REFINE" }).click();
  await expect(saveButton(page)).toBeDisabled();
  await expect(retryButton(page)).toBeDisabled();

  landRefine();
  await expect(page.getByText("refined: more brass")).toBeVisible();
  await expect(notice(page)).toHaveCount(0);

  await saveButton(page).click();
  await expect(openLink(page)).toBeVisible();
  const onScreen = await page.locator(".track-title a").evaluateAll((links) => links.map((a) => a.href.split("/").pop()));
  expect(uris[1]!.map((uri) => uri.split(":").pop())).toEqual(onScreen);
});

for (const [who, loggedIn, advice] of [
  ["a guest", false, "At worst there will be a second copy on Mixtape's account."],
  ["a connected visitor", true, "Check your Spotify library first: the playlist may already be there."],
] as const) {
  test(`${who} whose save lost its connection is told nobody knows if it worked`, async ({ page }) => {
    await serve(page, {
      "/auth/status": (route) => route.fulfill({ json: { loggedIn, owner: false } }),
      "/api/generate/stream": playRun,
      "/api/playlist": (route) => route.abort(),
    });
    await make(page);
    await saveButton(page).click();

    await expect(notice(page)).toContainText("we can't tell if a playlist was made");
    await expect(notice(page)).toContainText(advice);
    await expect(retryButton(page)).toBeEnabled();
  });
}
