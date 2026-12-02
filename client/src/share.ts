// The share button's decision, kept out of the DOM so it can be unit-tested
// under Node (no DOM lib here): `share`, `openWhatsApp` and `copy` are the
// browser, injected.
//
// What a share sends (2026-12-02): one message, not a bare link — the
// playlist's own Spotify link, a line saying it was made with Mixtape, and
// an invitation back to Mixtape to make one of your own. The friend opens
// the playlist straight in Spotify; the invitation is what brings them here.
// It is all in `text` (no separate `url`), because WhatsApp and other
// targets drop or reorder text when a share also carries a url.

export type ShareOutcome = "shared" | "dismissed" | "whatsapp" | "copied" | "failed";

export type ShareMessage = { title: string; text: string };

export async function shareOrCopy(
  message: ShareMessage,
  deps: {
    share?: (d: ShareMessage) => Promise<void>; // navigator.share, bound
    // opens WhatsApp with the message; false when the browser blocked it
    openWhatsApp?: (url: string) => boolean;
    copy: (text: string) => Promise<void>; // clipboard write
  },
): Promise<ShareOutcome> {
  if (deps.share) {
    try {
      await deps.share(message);
      return "shared";
    } catch (e) {
      // The user closed the sheet: that is a choice, not a failure to fall back from.
      if ((e as { name?: unknown } | null)?.name === "AbortError") return "dismissed";
      // Anything else (payload refused, no user gesture): the user asked to
      // share, and WhatsApp, then a copied message, is the nearest thing.
    }
  }
  // No share sheet (a laptop): WhatsApp is where people share these, so
  // open it with the message ready to send.
  if (deps.openWhatsApp?.(whatsappUrl(message.text))) return "whatsapp";
  try {
    await deps.copy(message.text);
    return "copied";
  } catch {
    // The clipboard can refuse (permissions, insecure context); the button
    // reports it rather than throwing into React's click handler.
    return "failed";
  }
}

export function whatsappUrl(text: string): string {
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

const PLAYLIST_URL_RE = /^https:\/\/open\.spotify\.com\/playlist\/([A-Za-z0-9]{22})(?:[?#/]|$)/;

// The playlist's Spotify link, without the ?si= tracking tail Spotify adds;
// anything that isn't a Spotify playlist link is passed through as is.
export function playlistLinkFor(spotifyUrl: string): string {
  const m = PLAYLIST_URL_RE.exec(spotifyUrl);
  return m ? `https://open.spotify.com/playlist/${m[1]}` : spotifyUrl;
}

// The message itself. `listenUrl` is the Spotify playlist when there is one,
// or the set's page on Mixtape (/m/<id>) for a jam set shared without saving.
// `origin` is this site: the invitation to make your own.
export function shareMessage({
  title,
  listenUrl,
  origin,
}: {
  title: string;
  listenUrl: string;
  origin: string;
}): ShareMessage {
  const name = title.trim() || "A mixtape";
  return {
    title: name,
    text: `🎧 ${name} — made with Mixtape\n${listenUrl}\n\nMake a mixtape of your own: ${origin}/`,
  };
}

// The share id when this page IS a share page, else null: a playlist id
// (22 chars), or a jam set shared without saving it (23, server/shares.ts).
export function sharedIdFrom(pathname: string): string | null {
  const m = /^\/m\/([A-Za-z0-9]{22,23})\/?$/.exec(pathname);
  return m ? m[1]! : null;
}
