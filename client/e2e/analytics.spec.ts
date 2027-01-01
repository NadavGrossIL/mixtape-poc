// Product analytics (src/analytics.ts): clicks and named events are sent, and
// nothing the visitor typed or picked is ever in them.

import { gunzipSync } from "node:zlib";
import { expect, test, type Page } from "@playwright/test";
import { REFINE, RUN, serve, stream } from "./helpers.ts";

// PostHog drops every event of a browser that looks automated.
test.use({
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
});
const LOOK_LIKE_A_PERSON = `
  Object.defineProperty(navigator, "webdriver", { get: () => false });
  Object.defineProperty(navigator, "userAgentData", { get: () => undefined });
`;

// PostHog packs a body in one of three ways: gzip, base64 in a form field, or
// plain JSON.
function unpack(body: Buffer): string {
  if (body[0] === 0x1f && body[1] === 0x8b) return gunzipSync(body).toString();
  const text = body.toString();
  return text.startsWith("data=") ? Buffer.from(decodeURIComponent(text.slice(5)), "base64").toString() : text;
}

// Stands in for PostHog, for a project with autocapture on. Keeps what it is sent.
async function posthog(page: Page): Promise<string[]> {
  const sent: string[] = [];
  await page.addInitScript(LOOK_LIKE_A_PERSON);
  await page.route("https://posthog.test/**", (route) => {
    const body = route.request().postDataBuffer();
    if (body) sent.push(unpack(body));
    return route.fulfill({
      json: { autocapture_opt_out: false },
      headers: { "access-control-allow-origin": "*" },
    });
  });
  return sent;
}

type Batch = { batch?: { properties: { $event_type?: string; $el_text?: string } }[] };
const clicked = (sent: string[]) =>
  sent
    .flatMap((body) => (JSON.parse(body) as Batch).batch ?? [])
    .filter((e) => e.properties.$event_type === "click")
    .map((e) => e.properties.$el_text);

test("clicks are sent, and never what the visitor typed or picked", async ({ page }) => {
  await serve(page, {
    "/auth/status": (route) => route.fulfill({ json: { loggedIn: true, owner: false } }),
    "/api/playlists": (route) =>
      route.fulfill({ json: { playlists: [{ id: "a".repeat(22), name: "MARK playlist", total: 3, mine: true }] } }),
    "/api/generate/stream": (route) => route.fulfill(stream(RUN)),
    "/api/adjust/stream": (route) => route.fulfill(stream(REFINE)),
  });
  const sent = await posthog(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  // PostHog records clicks only once it has loaded and read its settings
  await page.waitForLoadState("networkidle");

  const pick = async () => {
    await page.getByRole("button", { name: "start from a playlist" }).click();
    await page.getByRole("button", { name: "MARK playlist" }).click();
  };
  await pick();
  await page.getByRole("button", { name: "Remove MARK playlist" }).click();
  await pick();
  await page.getByRole("textbox", { name: "Playlist prompt" }).fill("MARK prompt");
  await page.getByRole("button", { name: "MAKE THE MIXTAPE" }).click();
  await page.getByRole("textbox", { name: "Refine the mixtape" }).fill("MARK note");
  await page.getByRole("button", { name: "REFINE" }).click();
  await page.getByRole("tab", { name: "Take 1" }).click();
  await page.getByRole("tab", { name: "MARK note" }).click();
  await page.getByRole("button", { name: "SAVE TO SPOTIFY" }).click();

  // the last event of the walk: once it is in, so is everything before it
  await expect.poll(() => sent.join("\n"), { timeout: 10_000 }).toContain("save_requested");
  const all = sent.join("\n");
  expect(all).not.toContain("MARK");
  // a label can quote the visitor, so none is sent
  expect(all).not.toContain("aria-label");
  // not the playlist rows, the picked playlist's ✕ or the take tabs
  expect(clicked(sent)).toEqual([
    "start from a playlist +",
    "start from a playlist +",
    "MAKE THE MIXTAPE",
    "REFINE",
    "SAVE TO SPOTIFY",
  ]);
});

for (const [who, answer] of [
  ["the owner", { json: { loggedIn: true, owner: true } }],
  ["a visitor the server could not identify", { status: 502, json: { error: "bad gateway" } }],
] as const) {
  test(`${who} is never tracked`, async ({ page }) => {
    await serve(page, { "/auth/status": (route) => route.fulfill(answer) });
    const loaded: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes("posthog")) loaded.push(r.url());
    });
    await page.goto("/");
    await expect(page.getByRole("textbox", { name: "Playlist prompt" })).toBeVisible();
    // posthog-js is asked for as soon as the answer is in
    await page.waitForLoadState("networkidle");
    expect(loaded).toEqual([]);
  });
}
