// Sharing: the page a shared link opens, and what a visitor is left with when
// neither the share sheet nor the clipboard takes the link.

import { expect, test, type Page } from "@playwright/test";
import { ask, CARD, moveFirstSongDown, RUN, runWith, serve, stream } from "./helpers.ts";

const ID = "37i9dQZF1DX4sWSpwq3LiO";
const PLAYLIST = `https://open.spotify.com/playlist/${ID}`;
const REFUSE_BOTH = `
  Object.defineProperty(navigator, "share", { value: undefined });
  Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new Error("refused")) } });
`;
// what a screen reader hears
const said = (page: Page) => page.locator(".vh[role=status]");

test.beforeEach(({ page }) => page.emulateMedia({ reducedMotion: "reduce" }));

test("a shared mixtape that is gone says so, and one that did not load can be tried again", async ({ page }) => {
  let status = 404;
  await serve(page, {
    [`/api/mixtape/${ID}`]: (route) =>
      route.fulfill({ status, json: status === 200 ? { mixtape: { ...CARD, id: ID, url: PLAYLIST } } : { error: "no" } }),
  });
  const tryAgain = page.getByRole("button", { name: "TRY AGAIN" });

  await page.goto(`/m/${ID}`);
  await expect(page.locator(".shared-missing")).toContainText(/isn.t here anymore/);
  await expect(said(page)).toHaveText(/isn.t here anymore/);
  await expect(tryAgain).toHaveCount(0);

  status = 500;
  await page.reload();
  await expect(page.locator(".shared-missing")).toContainText(/couldn.t load/i);
  await expect(said(page)).toHaveText(/couldn.t load/i);
  await tryAgain.click();
  await expect(tryAgain).toBeFocused();

  status = 200;
  await tryAgain.press("Enter");
  await expect(page.getByRole("heading", { name: CARD.title })).toBeVisible();
  await expect(page.getByRole("link", { name: "OPEN IN SPOTIFY" })).toHaveAccessibleName(/opens a new tab/);
  // the page is not told when the mixtape was made
  await expect(page.locator(".eyebrow")).not.toContainText("CUT");
});

test("when nothing can be copied, the link is written out and every other button says so", async ({ page }) => {
  await page.addInitScript(REFUSE_BOTH);
  let run = RUN.slice(0, -1); // drops after the songs, before the card
  await serve(page, {
    "/api/generate/stream": (route) => route.fulfill(stream(run)),
    "/api/playlist": (route) => route.fulfill(stream([{ event: "done", data: { playlistUrl: PLAYLIST, saved: false } }])),
  });
  await page.goto("/");
  await ask(page, "late night drive");
  await page.getByRole("button", { name: "Copy the 8 songs" }).click();
  await expect(page.getByRole("button", { name: "Couldn't copy" })).toBeVisible();

  run = RUN;
  await page.getByRole("button", { name: "TRY AGAIN" }).click();
  await page.getByRole("button", { name: "SAVE TO SPOTIFY" }).click();
  await page.getByRole("button", { name: "Share this mixtape" }).click();
  await expect(page.getByRole("link", { name: `/m/${ID}` })).toBeVisible();
  await expect(said(page)).toHaveText(/copy it by hand/);

  await page.getByText("want your own editable copy?").click();
  await page.getByRole("button", { name: "copy song list" }).click();
  await expect(page.locator(".pressed-mine button")).toHaveText("couldn't copy");
  await expect(said(page)).toHaveText(/couldn.t copy/i);

  await page.getByRole("button", { name: "New mixtape" }).click();
  await page.locator(".row-share").click();
  await expect(page.locator(".row-share")).toHaveText("couldn't copy");
  await expect(page.getByRole("link", { name: `/m/${ID}` })).toHaveCount(0);
});

test("a copied link is said once each time, the same words twice in a row too", async ({ page }) => {
  // every live region, followed the way a screen reader does
  await page.addInitScript(`
    Object.defineProperty(navigator, "share", { value: undefined });
    Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.resolve() } });
    window.heard = [];
    new MutationObserver((changes) => {
      const spoke = changes.map((c) => c.target.parentElement?.closest("[aria-live=polite], [role=status], [role=alert]"));
      for (const region of new Set(spoke)) if (region) window.heard.push(region.textContent.trim());
    }).observe(document, { subtree: true, characterData: true });
  `);
  await serve(page, {
    "/api/generate/stream": (route) => route.fulfill(stream(RUN)),
    "/api/playlist": (route) => route.fulfill(stream([{ event: "done", data: { playlistUrl: PLAYLIST, saved: false } }])),
  });
  await page.goto("/");
  await ask(page, "late night drive");
  await page.getByRole("button", { name: "SAVE TO SPOTIFY" }).click();
  const share = page.getByRole("button", { name: "Share this mixtape" });
  await share.click();
  await expect(share).toHaveText("link copied ✓");
  await share.click();
  await expect(said(page)).toHaveText("Link copied.");
  const heard = await page.evaluate<string[]>("window.heard");
  expect(heard.filter((line) => /copied/.test(line))).toEqual(["Link copied.", "Link copied."]);
});

test("sharing a jam set is about the set on screen: its error and its link go when a song moves", async ({ page }) => {
  await page.addInitScript(REFUSE_BOTH);
  const tracks = CARD.tracks.map((t, i) => (i === 5 ? { ...t, resolved: false, spotifyUri: null } : t));
  const sent: string[][] = [];
  let works = false;
  await serve(page, {
    "/api/generate/stream": (route) => route.fulfill(stream(runWith({ mode: "jam", tracks }))),
    "/api/share": (route) => {
      if (!works) return route.fulfill({ status: 500, json: { error: "no" } });
      sent.push(route.request().postDataJSON().uris);
      return route.fulfill({ json: { id: `${ID}1` } });
    },
  });
  await page.goto("/");
  await ask(page, "songs for a campfire");
  const share = page.getByRole("button", { name: "Share the set" });
  const notice = page.locator(".share-notice");
  const link = page.getByRole("link", { name: `/m/${ID}1` });

  await share.click();
  await expect(notice).toHaveCount(1);
  await moveFirstSongDown(page);
  await expect(notice).toHaveCount(0);

  works = true;
  await share.click();
  await expect(link).toHaveCount(1);
  await moveFirstSongDown(page);
  await expect(link).toHaveCount(0);

  await share.click();
  await expect(link).toHaveCount(1);
  const [first, second, ...rest] = tracks.map((t) => t.spotifyUri).filter((uri) => uri !== null);
  expect(sent).toEqual([
    [second, first, ...rest],
    [first, second, ...rest],
  ]);
});
