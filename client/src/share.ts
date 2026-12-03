// The share button's decisions, kept out of the DOM so they can be
// unit-tested under Node (no DOM lib here): the share sheet is the browser,
// injected.
//
// What a share sends (2026-12-02): one message, not a bare link — the
// playlist's own Spotify link, a line saying it was made with Mixtape, and
// an invitation back to Mixtape to make one of your own. The friend opens
// the playlist straight in Spotify; the invitation is what brings them here.
// It is all in `text` (no separate `url`), because WhatsApp and other
// targets drop or reorder text when a share also carries a url.

// How a tap ended, for analytics and the button's feedback. "whatsapp" /
// "email" / "copied" come from the laptop's menu (shareOptions below).
export type ShareOutcome = "shared" | "dismissed" | "whatsapp" | "email" | "copied" | "failed";

export type ShareMessage = { title: string; text: string };

// A phone's own share sheet first: it already lists WhatsApp, Messages,
// Instagram, Mail and Copy, ordered by what this person uses, so the app
// never puts a menu of its own in front of it. "unavailable" (no sheet, as
// on most laptops, or a sheet that refused the payload) means: show the menu.
export async function shareViaSheet(
  message: ShareMessage,
  share?: (d: ShareMessage) => Promise<void>, // navigator.share, bound
): Promise<"shared" | "dismissed" | "unavailable"> {
  if (!share) return "unavailable";
  try {
    await share(message);
    return "shared";
  } catch (e) {
    // The user closed the sheet: that is a choice, not a failure to fall back from.
    if ((e as { name?: unknown } | null)?.name === "AbortError") return "dismissed";
    // Anything else (payload refused, no user gesture): the user asked to
    // share, and the menu is the nearest thing to the sheet.
    return "unavailable";
  }
}

// The laptop's menu, in order. WhatsApp and email are links (a real <a>, so
// no popup blocker stands in the way); the two copies are for everywhere
// else — Slack, Discord, a DM — with or without the invitation.
export type ShareOption =
  | { id: "whatsapp" | "email"; label: string; href: string }
  | { id: "copy-message" | "copy-link"; label: string; copy: string };

export function shareOptions(message: ShareMessage, listenUrl: string): ShareOption[] {
  const onSpotify = PLAYLIST_URL_RE.test(listenUrl);
  return [
    { id: "whatsapp", label: "WhatsApp", href: whatsappUrl(message.text) },
    { id: "copy-message", label: "Copy message", copy: message.text },
    { id: "copy-link", label: onSpotify ? "Copy Spotify link" : "Copy link", copy: listenUrl },
    {
      id: "email",
      label: "Email",
      href: `mailto:?subject=${encodeURIComponent(`${message.title} — a mixtape`)}&body=${encodeURIComponent(message.text)}`,
    },
  ];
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
