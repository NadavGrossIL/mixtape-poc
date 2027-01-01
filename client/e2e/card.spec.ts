// The home page and the card a visitor gets: on a phone from the prompt to the
// saved playlist, by keyboard alone, and in Hebrew.

import { expect, test, type Page } from "@playwright/test";
import { ask, CARD, moveFirstSongDown, RUN, runWith, serve, stream } from "./helpers.ts";

const PHONE = { width: 390, height: 844 };
const PLAYLIST = "https://open.spotify.com/playlist/37i9dQZF1DX4sWSpwq3LiO";
const LONG_LINK = `${PLAYLIST}?si=0123456789abcdef0123456789abcdef`;
const [FIRST, , , FOURTH] = CARD.tracks;
const nameOf = (t = FIRST) => `${t!.artist} — ${t!.title}`;

// The words that run out of their box, and the page when it scrolls sideways.
const tooWide = (page: Page) =>
  page.locator("html, body *").evaluateAll((all) =>
    all
      .filter((el) => el.tagName === "HTML" || [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()))
      .filter((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1)
      .filter((el) => el.ownerDocument.defaultView.getComputedStyle(el).overflowX === "visible")
      .map((el) => `${el.tagName} ${el.className}`)
  );

// design.md: a link that leaves the site says so in its name.
async function expectLeavingLinksToSaySo(page: Page) {
  const links = page.locator('a[target="_blank"]');
  await expect(links).not.toHaveCount(0);
  for (const link of await links.all()) await expect(link).toHaveAccessibleName(/opens (in )?a new tab|opens Spotify/);
}

test.beforeEach(({ page }) => page.emulateMedia({ reducedMotion: "reduce" }));

test("on a phone the home page fits, each section has a heading, and links that leave say so", async ({ page }) => {
  await page.setViewportSize(PHONE);
  const tape = { title: "Shelf Tape", url: PLAYLIST, pressedAt: Date.now() };
  await page.addInitScript((mine) => localStorage.setItem("mixtape.recent.v1", mine), JSON.stringify([tape]));
  await serve(page, {
    "/api/latest": (route) => route.fulfill({ json: { mixtapes: [{ ...tape, id: "a".repeat(22), vibe: "v" }] } }),
  });
  await page.goto("/");

  for (const name of ["or start from one of these", "example mixtape", "your mixtapes", "fresh off the press"]) {
    await expect(page.getByRole("heading", { name, level: 2 })).toBeVisible();
  }
  await expectLeavingLinksToSaySo(page);
  expect(await tooWide(page)).toEqual([]);
});

test("on a phone, from a prompt with a long link to the saved playlist, nothing is wider than the screen", async ({ page }) => {
  await page.setViewportSize(PHONE);
  const prompt = `songs like ${LONG_LINK} please`;
  await serve(page, {
    "/api/generate/stream": (route) => route.fulfill(stream(runWith({ prompt }))),
    "/api/playlist": (route) =>
      route.fulfill(stream([{ event: "creating" }, { event: "done", data: { playlistUrl: PLAYLIST, saved: false } }])),
  });
  await page.goto("/");
  await ask(page, prompt);
  await expect(page.getByRole("heading", { name: CARD.title })).toBeFocused();
  await expect(page.locator(".prompt-line")).toContainText(LONG_LINK);
  expect(await tooWide(page)).toEqual([]);

  await page.getByRole("button", { name: "SAVE TO SPOTIFY" }).click();
  await expect(page.getByRole("link", { name: "OPEN IN SPOTIFY" })).toBeFocused();
  await expectLeavingLinksToSaySo(page);
  expect(await tooWide(page)).toEqual([]);
});

test("on a 320px phone, with larger text, the line about where a song came from is never cut", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await serve(page, { "/api/generate/stream": (route) => route.fulfill(stream(RUN)) });
  await page.goto("/");
  await ask(page, "late night drive");
  await page.getByRole("button", { name: /How it was made/ }).click();
  await page.addStyleTag({ content: ".track-source { font-size: 17px }" }); // 13px, a third larger
  const lines = page.locator(".track-source-text");
  await expect(lines).toHaveCount(CARD.tracks.length);
  await expect(lines.first()).toBeVisible();
  expect(await lines.evaluateAll((all) => all.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent))).toEqual([]);
});

test.describe("with a finger, not a mouse", () => {
  test.use({ viewport: PHONE, isMobile: true, hasTouch: true });

  test("make another one brings the prompt box back on screen, ready to type", async ({ page }) => {
    await serve(page, { "/api/generate/stream": (route) => route.fulfill(stream(RUN)) });
    page.on("dialog", (dialog) => dialog.accept());
    await page.goto("/");
    await ask(page, "a rainy drive");
    await expect(page.getByRole("heading", { name: CARD.title })).toBeFocused();

    await page.getByRole("button", { name: "make another one" }).tap();
    const box = page.getByRole("textbox", { name: "Playlist prompt" });
    await expect(box).toBeInViewport();
    await expect(box).toBeFocused();
  });
});

test("the date on a card is the day it was made, after a reload on another day too", async ({ page }) => {
  await page.clock.setFixedTime("2026-12-24T12:00:00Z");
  await serve(page, { "/api/generate/stream": (route) => route.fulfill(stream(RUN)) });
  await page.goto("/");
  await ask(page, "late night drive");
  await expect(page.locator(".eyebrow")).toContainText("CUT 24 DEC 26");

  await page.clock.setFixedTime("2026-12-26T12:00:00Z");
  await page.reload();
  await expect(page.locator(".eyebrow")).toContainText("CUT 24 DEC 26");
});

test("by keyboard, a moved song is named with its place, and a replaced row keeps the focus", async ({ page }) => {
  let mayAnswer = Promise.resolve();
  await serve(page, {
    "/api/generate/stream": (route) => route.fulfill(stream(RUN)),
    "/api/adjust/stream": async (route) => {
      await mayAnswer;
      const { card, position } = route.request().postDataJSON();
      card.tracks[position] = { ...card.tracks[position], artist: "The New One", title: "Fresh Song", spotifyUri: "spotify:track:new" };
      return route.fulfill(stream([{ event: "done", data: { card } }]));
    },
  });
  await page.goto("/");
  await ask(page, "late night drive");

  const song = page.getByRole("link", { name: nameOf(FIRST) });
  await moveFirstSongDown(page);
  await expect(page.locator("[id^=DndLiveRegion]")).toHaveText(`Dropped ${nameOf(FIRST)}, song 2 of 8.`);
  await expect(page.locator(".track-row").nth(1)).toContainText(nameOf(FIRST));
  await expect(song).toBeFocused();

  await page.getByRole("button", { name: `Replace track 4, ${nameOf(FOURTH)}` }).press("Enter");
  await expect(page.getByRole("link", { name: "The New One — Fresh Song" })).toBeFocused();
  // the record beside the card is the panel of the tab picked above it
  await expect(page.getByRole("tabpanel", { name: /take 2/i })).toBeVisible();

  // a visitor who has moved on by then stays where they are
  let answer = () => {};
  mayAnswer = new Promise((done) => (answer = done));
  await page.getByRole("button", { name: "Replace track 5" }).press("Enter");
  await song.focus();
  answer();
  await expect(page.locator(".track-row").nth(4)).toContainText("Fresh Song");
  await expect(song).toBeFocused();
});

test("a Hebrew title and vibe read from the right, and so does a Hebrew prompt inside its English line", async ({ page }) => {
  const prompt = "שירים לנסיעה!";
  const card = { title: "לילה בתל אביב", vibe: "רוח מהים.", prompt };
  await serve(page, { "/api/generate/stream": (route) => route.fulfill(stream(runWith(card))) });
  await page.goto("/");
  await ask(page, prompt);

  await expect(page.locator(".card-title")).toHaveCSS("direction", "rtl");
  await expect(page.locator(".vibe")).toHaveCSS("direction", "rtl");
  await expect(page.locator(".prompt-line")).toHaveCSS("direction", "ltr");
  await expect(page.locator(".prompt-line").getByText(prompt)).toHaveCSS("direction", "rtl");
});
