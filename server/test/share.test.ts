// Sharing sends one message: the Spotify playlist, "made with Mixtape", and
// an invitation to make your own. Share sheet first; without one, WhatsApp;
// failing that, the message is copied. Dismissing the sheet is not a
// fallback; nothing here ever throws at the button.

import test from "node:test";
import assert from "node:assert";
import { playlistLinkFor, shareMessage, shareOrCopy, whatsappUrl } from "../../client/src/share.ts";

const ID = "37i9dQZF1DX0XUsuxWHRQd";
const PLAYLIST = `https://open.spotify.com/playlist/${ID}`;
const ORIGIN = "https://mix.test";
const MESSAGE = shareMessage({ title: "late-night drive", listenUrl: PLAYLIST, origin: ORIGIN });

// A clipboard is what it holds; a copy pushes to it.
function fakeClipboard() {
  const clipboard = { written: [] as string[] };
  const copy = async (text: string) => {
    clipboard.written.push(text);
  };
  return { clipboard, copy };
}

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

test("with a native share sheet the message is shared, not opened in WhatsApp or copied", async () => {
  const { clipboard, copy } = fakeClipboard();
  let received: unknown = null;
  const share = async (d: unknown) => {
    received = d;
  };
  const opened: string[] = [];
  const outcome = await shareOrCopy(MESSAGE, { share, openWhatsApp: (u) => (opened.push(u), true), copy });
  assert.strictEqual(outcome, "shared");
  // text only, no separate url: WhatsApp drops or reorders text that rides with a url
  assert.deepStrictEqual(received, MESSAGE);
  assert.deepStrictEqual(opened, []);
  assert.deepStrictEqual(clipboard.written, []);
});

test("without a share sheet WhatsApp opens with the message", async () => {
  const { clipboard, copy } = fakeClipboard();
  const opened: string[] = [];
  const outcome = await shareOrCopy(MESSAGE, { openWhatsApp: (u) => (opened.push(u), true), copy });
  assert.strictEqual(outcome, "whatsapp");
  assert.deepStrictEqual(opened, [whatsappUrl(MESSAGE.text)]);
  assert.deepStrictEqual(clipboard.written, []);
});

test("when WhatsApp can't open (popup blocked) the message is copied", async () => {
  const { clipboard, copy } = fakeClipboard();
  const outcome = await shareOrCopy(MESSAGE, { openWhatsApp: () => false, copy });
  assert.strictEqual(outcome, "copied");
  assert.deepStrictEqual(clipboard.written, [MESSAGE.text]);
});

// A share sheet that rejects the way the browser does: a named DOMException-like error.
function refusingShare(name: string) {
  return async () => {
    const err = new Error(`share refused: ${name}`);
    err.name = name;
    throw err;
  };
}

test("closing the share sheet is not a fallback", async () => {
  const { clipboard, copy } = fakeClipboard();
  const opened: string[] = [];
  const outcome = await shareOrCopy(MESSAGE, {
    share: refusingShare("AbortError"),
    openWhatsApp: (u) => (opened.push(u), true),
    copy,
  });
  assert.strictEqual(outcome, "dismissed");
  assert.deepStrictEqual(opened, []);
  assert.deepStrictEqual(clipboard.written, []);
});

test("a share sheet that refuses the payload falls back to WhatsApp", async () => {
  const { copy } = fakeClipboard();
  const outcome = await shareOrCopy(MESSAGE, {
    share: refusingShare("NotAllowedError"),
    openWhatsApp: () => true,
    copy,
  });
  assert.strictEqual(outcome, "whatsapp");
});

const refusingCopy = async () => {
  throw new Error("clipboard refused");
};

test("when nothing takes the message the outcome is failed, never a throw", async () => {
  await assert.doesNotReject(async () => {
    const outcome = await shareOrCopy(MESSAGE, {
      share: refusingShare("TypeError"),
      openWhatsApp: () => false,
      copy: refusingCopy,
    });
    assert.strictEqual(outcome, "failed");
  });
});
