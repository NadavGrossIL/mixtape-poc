// Sharing sends one message: the Spotify playlist, "made with Mixtape", and
// an invitation to make your own. A phone's share sheet first; without one
// (a laptop), a menu: WhatsApp, copy the message, copy the link, email.
// Dismissing the sheet is not a fallback; nothing here throws at the button.

import test from "node:test";
import assert from "node:assert";
import { playlistLinkFor, shareMessage, shareOptions, shareViaSheet, whatsappUrl } from "../../client/src/share.ts";

const ID = "37i9dQZF1DX0XUsuxWHRQd";
const PLAYLIST = `https://open.spotify.com/playlist/${ID}`;
const ORIGIN = "https://mix.test";
const MESSAGE = shareMessage({ title: "late-night drive", listenUrl: PLAYLIST, origin: ORIGIN });

test("the message carries the Spotify playlist, says Mixtape made it, and invites the friend to make one", () => {
  assert.equal(MESSAGE.title, "late-night drive");
  assert.equal(
    MESSAGE.text,
    `🎧 late-night drive — made with Mixtape\n${PLAYLIST}\n\nMake a mixtape of your own: ${ORIGIN}/`,
  );
});

test("an empty title still reads as a sentence", () => {
  const m = shareMessage({ title: "  ", listenUrl: PLAYLIST, origin: ORIGIN });
  assert.ok(m.text.startsWith("🎧 A mixtape — made with Mixtape\n"));
});

test("the listen link is the Spotify playlist itself, without Spotify's tracking tail", () => {
  assert.equal(playlistLinkFor(`${PLAYLIST}?si=abc123`), PLAYLIST);
  assert.equal(playlistLinkFor(PLAYLIST), PLAYLIST);
  // anything else is passed through as given
  assert.equal(playlistLinkFor("https://open.spotify.com/album/x"), "https://open.spotify.com/album/x");
});

test("the WhatsApp link carries the whole message, encoded", () => {
  const url = whatsappUrl(MESSAGE.text);
  assert.ok(url.startsWith("https://wa.me/?text="));
  assert.equal(decodeURIComponent(url.slice("https://wa.me/?text=".length)), MESSAGE.text);
});

test("the share sheet gets the message as title and text only", async () => {
  let received: unknown = null;
  const outcome = await shareViaSheet(MESSAGE, async (d) => {
    received = d;
  });
  assert.strictEqual(outcome, "shared");
  // no separate url: WhatsApp drops or reorders text that rides with a url
  assert.deepStrictEqual(received, MESSAGE);
});

test("without a share sheet the menu is shown", async () => {
  assert.strictEqual(await shareViaSheet(MESSAGE), "unavailable");
});

// A share sheet that rejects the way the browser does: a named DOMException-like error.
function refusingShare(name: string) {
  return async () => {
    const err = new Error(`share refused: ${name}`);
    err.name = name;
    throw err;
  };
}

test("closing the share sheet is a choice, not a reason to show the menu", async () => {
  assert.strictEqual(await shareViaSheet(MESSAGE, refusingShare("AbortError")), "dismissed");
});

test("a share sheet that refuses the payload falls back to the menu, never a throw", async () => {
  await assert.doesNotReject(async () => {
    assert.strictEqual(await shareViaSheet(MESSAGE, refusingShare("NotAllowedError")), "unavailable");
  });
});

test("the menu: WhatsApp, copy the message, copy the Spotify link, email — in that order", () => {
  const options = shareOptions(MESSAGE, PLAYLIST);
  assert.deepStrictEqual(
    options.map((o) => [o.id, o.label]),
    [
      ["whatsapp", "WhatsApp"],
      ["copy-message", "Copy message"],
      ["copy-link", "Copy Spotify link"],
      ["email", "Email"],
    ],
  );
  const by = Object.fromEntries(options.map((o) => [o.id, o]));
  assert.equal("href" in by.whatsapp! && by.whatsapp.href, whatsappUrl(MESSAGE.text));
  assert.equal("copy" in by["copy-message"]! && by["copy-message"].copy, MESSAGE.text);
  // the bare playlist, for someone who doesn't want the invitation
  assert.equal("copy" in by["copy-link"]! && by["copy-link"].copy, PLAYLIST);
});

test("the email option carries the title as subject and the whole message as body", () => {
  const email = shareOptions(MESSAGE, PLAYLIST).find((o) => o.id === "email");
  assert.ok(email && "href" in email);
  const url = new URL(email.href);
  assert.equal(url.protocol, "mailto:");
  assert.equal(url.searchParams.get("subject"), "late-night drive — a mixtape");
  assert.equal(url.searchParams.get("body"), MESSAGE.text);
});

test("a jam set's link is on Mixtape, so its copy option doesn't say Spotify", () => {
  const page = `${ORIGIN}/m/${"C".repeat(23)}`;
  const link = shareOptions(shareMessage({ title: "set", listenUrl: page, origin: ORIGIN }), page).find(
    (o) => o.id === "copy-link",
  );
  assert.ok(link && "copy" in link);
  assert.equal(link.label, "Copy link");
  assert.equal(link.copy, page);
});
