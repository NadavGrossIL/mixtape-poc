// Making and refining a mixtape, on the parts only a real page can show: what
// STOP does to the request, and what the visitor is told when something breaks.

import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { ask, CARD, REFINE, RUN, serve, sse, stream } from "./helpers.ts";

const PHONE = { width: 390, height: 844 };
const playRun = (route: Route) => route.fulfill(stream(RUN));
const cardTitle = (page: Page) => page.getByRole("heading", { name: CARD.title });

// A real server, for what route.fulfill can't do: a stream that stays open
// after `events`, until the page hangs up or cut() breaks the connection.
async function liveStream(events: typeof RUN) {
  const seen: string[] = [];
  const server = createServer((_req, res) => {
    seen.push("asked");
    res.on("close", () => seen.push("closed"));
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(sse(events));
  });
  await once(server.listen(0, "127.0.0.1").unref(), "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  return {
    seen,
    answer: (route: Route) => route.continue({ url }),
    cut: () => server.closeAllConnections(),
  };
}
// a run three songs in, and a refine with its first change
const THREE_SONGS = RUN.slice(0, RUN.findIndex((e) => e.event === "track") + 3);
const ONE_CHANGE = REFINE.slice(0, REFINE.findIndex((e) => e.event === "change") + 1);

// The button turns into STOP under the visitor's finger, and a stopped run
// still counts toward the day's few.
async function doubleTapThenStop(page: Page, button: Locator) {
  await page.clock.pauseAt(60_000);
  await button.click();
  await page.clock.runFor(400);
  await button.click();
  await page.clock.runFor(400);
  await expect(button).toHaveText("STOP");
  await button.click();
}

test("a double tap on MAKE THE MIXTAPE leaves the run going; STOP later closes it", async ({ page }) => {
  const live = await liveStream(THREE_SONGS);
  await serve(page, { "/api/generate/stream": live.answer });
  await page.setViewportSize(PHONE);
  await page.clock.install({ time: 0 });
  await page.goto("/");
  await page.getByRole("textbox").fill("late night drive");

  await doubleTapThenStop(page, page.locator(".composer-bar .btn-press"));

  await expect(page.locator(".run-notice")).toContainText("Stopped at 3 of 8");
  await expect.poll(() => live.seen).toEqual(["asked", "closed"]);
});

test("a double tap on REFINE leaves the refine going; STOP later closes it", async ({ page }) => {
  const live = await liveStream(ONE_CHANGE);
  await serve(page, { "/api/generate/stream": playRun, "/api/adjust/stream": live.answer });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.install({ time: 0 });
  await page.goto("/");
  await ask(page, "late night drive");
  await expect(cardTitle(page)).toBeVisible();
  await page.getByRole("textbox").fill("more brass");

  await doubleTapThenStop(page, page.locator(".refine-btn"));

  await expect(page.locator(".refine-notice")).toContainText("Stopped — the card is unchanged.");
  await expect.poll(() => live.seen).toEqual(["asked", "closed"]);
});

test("a connection cut midway is said as that, not as being offline", async ({ page }) => {
  const live = await liveStream(THREE_SONGS);
  await serve(page, { "/api/generate/stream": live.answer });
  await page.goto("/");
  await ask(page, "late night drive");
  await expect(page.locator(".sleeve-song")).toHaveCount(3);

  live.cut();

  await expect(page.locator(".run-notice")).toContainText("The connection dropped mid-run.");
});

test("on a phone STOP is gone once the run is done, while the checks are shown", async ({ page }) => {
  await serve(page, { "/api/generate/stream": playRun });
  await page.setViewportSize(PHONE);
  await page.clock.install({ time: 0 });
  await page.goto("/");
  await page.clock.pauseAt(60_000);
  await ask(page, "late night drive");

  await expect(page.locator(".composer-bar")).toContainText("done — checking on Spotify");
  // the page's one live region says so, not this line as well
  await expect(page.getByRole("status")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "STOP" })).toHaveCount(0);
  await page.clock.runFor(3_000);
  await expect(cardTitle(page)).toBeVisible();
});

test("a run that fails on the server says why, and a refine that fails leaves the card alone", async ({ page }) => {
  const busy = (route: Route) => route.fulfill(stream([{ event: "error", data: { code: "curator-busy" } }]));
  let runs = 0;
  await serve(page, {
    "/api/generate/stream": (route) => (++runs === 1 ? busy(route) : playRun(route)),
    "/api/adjust/stream": busy,
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await ask(page, "late night drive");
  await expect(page.locator(".home-notice")).toContainText("busy right now");

  await ask(page, "late night drive");
  await expect(cardTitle(page)).toBeVisible();
  await ask(page, "more brass");
  await expect(page.locator(".refine-notice")).toContainText("busy right now");
  await expect(page.locator(".track-row").first()).toContainText(CARD.tracks[0]!.title);
});

test("Hebrew typed in the prompt box or the refine box reads from the right", async ({ page }) => {
  await serve(page, { "/api/generate/stream": playRun });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const box = page.getByRole("textbox");
  await box.fill("נסיעה ארוכה בלילה");
  await expect(box).toHaveCSS("direction", "rtl");
  await box.press("Enter");
  await expect(cardTitle(page)).toBeVisible();
  await box.fill("יותר גיטרות");
  await expect(box).toHaveCSS("direction", "rtl");
});

test("a refine sent with Enter keeps the cursor in its box", async ({ page }) => {
  let landRefine = () => {};
  await serve(page, {
    "/api/generate/stream": playRun,
    "/api/adjust/stream": (route) => {
      landRefine = () => void route.fulfill(stream(REFINE));
    },
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await ask(page, "late night drive");
  await expect(cardTitle(page)).toBeVisible();
  const box = page.getByRole("textbox");
  await box.fill("more brass");
  await box.press("Enter");
  await expect(page.locator(".refine-btn")).toHaveText("STOP");
  await expect(box).not.toBeEditable();
  // the covers fade while it works; the words stay, since they are being read
  await expect(page.locator(".track-row").first()).toHaveCSS("opacity", "1");

  landRefine();
  await expect(box).toBeEditable();
  await expect(box).toBeFocused();
});

test("putting an earlier take back leaves the focus on that take", async ({ page }) => {
  await serve(page, {
    "/api/generate/stream": playRun,
    "/api/adjust/stream": (route) => route.fulfill(stream(REFINE)),
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await ask(page, "late night drive");
  await expect(cardTitle(page)).toBeVisible();
  await page.getByRole("textbox").fill("more brass");
  await page.getByRole("button", { name: "REFINE" }).click();

  const take = page.getByRole("tab", { name: /Take 1/ });
  await take.click();
  await page.getByRole("button", { name: /Use take 1/ }).press("Enter");
  await expect(take).toHaveAccessibleName(/on the card/);
  await expect(take).toBeFocused();
});

test("a card the page can't draw is said, and RELOAD brings the last one back", async ({ page }) => {
  const broken = { ...CARD, tracks: CARD.tracks.map((t) => ({ ...t, title: null })) };
  await serve(page, {
    "/api/generate/stream": playRun,
    "/api/adjust/stream": (route) => route.fulfill(stream([{ event: "done", data: { card: broken } }])),
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await ask(page, "late night drive");
  await expect(cardTitle(page)).toBeVisible();
  await page.getByRole("textbox").fill("more brass");
  await page.getByRole("button", { name: "REFINE" }).click();

  await expect(page.getByText("Something broke on this page")).toBeVisible();
  await page.getByRole("button", { name: "RELOAD" }).click();
  await expect(cardTitle(page)).toBeVisible();
});
